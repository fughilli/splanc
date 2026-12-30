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
//! the engine's lock (the firmware's `player_mutex`). Nothing is persisted: the
//! map is seeded at start (e.g. from an Art-Net cube layout), effects are
//! redeployed by the app / agent.

use ledmapper_player_ffi as ffi;
use ledmapper_player_rs::server::FrameHandler;
use ledmapper_player_rs::udp_control::OscSink;
use ledmapper_player_rs::wire::{to_wire, Rgb, RGB_ORDER};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// The LEDs the engine can hold (ffi.rs `FX_TOPO_CAP`, led_caps.bzl).
pub const MAX_LEDS: usize = ffi::FX_TOPO_CAP;

/// Reply buffer for `lm_player_handle`: a get_stored_map window or an effect's
/// uniform manifest is the largest reply (well under this).
const REPLY_CAP: usize = 256 * 1024;
/// ClientMessage / ServerMessage arm numbers this layer needs.
const ARM_SUBMIT_MAP: u32 = 13;
const SMSG_RESULT_READY: i32 = 8;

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
            }),
            cert_sha256: id.cert_sha256.clone(),
        })
    }

    /// The brightness stored before this start (0: none), before the first frame.
    pub fn restore_brightness(&self, stored: u8) {
        let _g = self.inner.lock().expect("fx engine mutex poisoned");
        // SAFETY: under the engine lock (the firmware's player_mutex).
        unsafe { ffi::lm_brightness_restore(stored) };
    }

    /// The brightness to store now, if a user's level has settled (then marked as stored).
    pub fn take_kept_brightness(&self, now_ms: i64) -> Option<u8> {
        let _g = self.inner.lock().expect("fx engine mutex poisoned");
        // SAFETY: as above.
        unsafe {
            let v = ffi::lm_brightness_due(now_ms);
            (v != 0).then(|| {
                ffi::lm_brightness_stored(v);
                v
            })
        }
    }

    /// Store a map (positions in metres, LED `i` at `positions[i]`) as if the
    /// app had uploaded it: the same submit_map decode path, so get_stored_map,
    /// `led.uv`, the room frame etc. all see it.
    pub fn seed_map(&self, map_id: &str, positions: &[[f32; 3]]) -> Result<(), String> {
        let frame = submit_map_frame(map_id, positions);
        let reply = self.handle(&frame, 0, 0).map_err(|e| e.to_string())?;
        match reply.as_deref().map(reply_arm) {
            Some(Some(SMSG_RESULT_READY)) => Ok(()),
            _ => Err(format!("seeded map {map_id:?} ({} LEDs) was rejected", positions.len())),
        }
    }

    /// Run one client frame, returning the encoded reply (None: fire-and-forget).
    pub fn handle(&self, frame: &[u8], recv_ms: i64, send_ms: i64) -> Result<Option<Vec<u8>>, &'static str> {
        if frame.is_empty() {
            return Err("decode");
        }
        let mut g = self.inner.lock().expect("fx engine mutex poisoned");
        let inner = &mut *g;
        let mut ch = ffi::LmUploadChunk { upload_id: 0, seq: 0, payload_off: 0, payload_len: 0, kind: 0, last: 0, total: 0 };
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
                dispatch(&mut inner.out, &whole, recv_ms, send_ms)
            }
            0 => dispatch(&mut inner.out, frame, recv_ms, send_ms),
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

/// OSC on udp/9000 (`udp_control`): each datagram straight into ffi.rs
/// `lm_osc_ingest` under the engine lock, as the firmware's lwIP `osc_task`
/// does under `player_mutex`. It writes the visible deck's uniforms (both decks
/// when they hold the same effect), resolving `/name`, `/name/x`, `/name/i`,
/// `/name/c/r` through the active effect's manifest; it is applied on arrival,
/// so the next frame's update() reads it.
impl OscSink for FxEngine {
    fn osc(&self, datagram: &[u8]) -> u32 {
        let _g = self.inner.lock().expect("fx engine mutex poisoned");
        // SAFETY: under the engine lock (the firmware's player_mutex); `datagram`
        // is live for the call.
        unsafe { ffi::lm_osc_ingest(datagram.as_ptr(), datagram.len()) }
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

/// `lm_player_handle` into `out`, swapping a live update's reply for its
/// ControlAck the way the firmware transport does.
fn dispatch(out: &mut [u8], frame: &[u8], recv_ms: i64, send_ms: i64) -> Result<Option<Vec<u8>>, &'static str> {
    // SAFETY: under the engine lock; `frame` and `out` are live for the call.
    let n = unsafe { ffi::lm_player_handle(frame.as_ptr(), frame.len(), recv_ms, send_ms, out.as_mut_ptr(), out.len()) };
    if n > 0 {
        // SAFETY: as above.
        let ack = unsafe { ffi::lm_take_control_ack(out.as_mut_ptr(), out.len()) };
        if ack > 0 {
            return Ok(Some(out[..ack as usize].to_vec()));
        }
    }
    encoded(out, n)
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
