//! TEST ONLY (branch lab/mini-field): the field data log of three splanc.minis, one text line
//! per record on the USB console. Times are µs: `t` this board's clock, `m` mesh time.
//! //tools/minilab:minilab.py reads them. Scaled integers, no floats.
//!
//!   @O m off hops-hex-onset hops-hex-low level   the microphone's 10 ms onsets, 10 a line
//!                                                (16-bit hex each, x 256), level x 1000
//!   @R t m from body-hex    a beat packet heard      @T t m body-hex   ours, sent
//!   @B t m me mesh solo mic live | consensus coherence | own bpm conf tc pc | pool bpm conf
//!      streams | evidence bpm conf | oscillator bpm conf | out bpm phase count conf | octave
//!      votes, outvoted, switches, counter jumps, adoptions, clock steps, dropped
//!      (bpm x 100, the rest x 1000)
//!   @S t node own quality weight rho lag      per pooled stream (x 1000; lag in hops x 1000)
//!   @P t node age_ms osc-bpm conf ev-bpm conf phase-diff count-diff    per neighbour
//!   @F t m count phase period late     the first frame of a beat: when its light was on
//!      (t, m), the beat phase it was drawn at (x 1000), the beat's period (µs), and how long
//!      after the beat it was lit (µs)
//!   @E t peer seq t1us t1sub span t2us t2sub turn ppb rttx4 rejected phase-self phase-peer
//!      (mesh_ffi.rs) a ranging exchange, raw 1/640 µs
//!   @G t gap pass show      the light task came round late (lab.h), µs
//!   @H t boots temp_c100 heap heap_min largest drops synth     once a second (main.cpp)
//!   @A m first-sample hex      microphone samples, mu-law 16 kHz (LAB PCM <ms>)

use core::fmt::Write;
use core::ptr::addr_of_mut;
use core::sync::atomic::{AtomicBool, AtomicU32, Ordering};

/// This board's clock, µs.
fn raw_mono_us() -> i64 {
    // SAFETY: esp_timer is up whenever this code runs.
    unsafe { super::clock_ffi::raw_mono_us() }
}

extern "C" {
    fn lm_lab_text(s: *const u8, n: u32);
}

pub struct Line {
    b: [u8; 400],
    n: usize,
}
impl Line {
    pub fn new() -> Line {
        Line { b: [0; 400], n: 0 }
    }
    pub fn hex(&mut self, b: &[u8]) {
        for x in b {
            let _ = write!(self, "{x:02x}");
        }
    }
    pub fn send(mut self) {
        let _ = self.write_str("\n");
        // SAFETY: copied by the callee.
        unsafe { lm_lab_text(self.b.as_ptr(), self.n as u32) }
    }
}
impl Write for Line {
    fn write_str(&mut self, s: &str) -> core::fmt::Result {
        let n = s.len().min(self.b.len() - self.n);
        self.b[self.n..self.n + n].copy_from_slice(&s.as_bytes()[..n]);
        self.n += n;
        Ok(())
    }
}

/// The data log is on (LAB LOG off: only the firmware's own lines).
static LOG: AtomicBool = AtomicBool::new(true);
/// Listen to the microphone while the mesh is on (LAB MIC off: ranging and sync only).
static MIC_ON: AtomicBool = AtomicBool::new(true);
/// The made-up click track, BPM x 100 (0: the microphone's own onsets).
static SYNTH: AtomicU32 = AtomicU32::new(0);

pub fn on() -> bool {
    LOG.load(Ordering::Relaxed)
}

fn k(v: f32, by: f32) -> i32 {
    if v.is_finite() {
        (v * by) as i32
    } else {
        i32::MIN
    }
}

struct Batch {
    m0: i64,
    n: usize,
    onset: [u16; 10],
    low: [u16; 10],
    rng: u32,
    next_ms: u32,
}
static mut BATCH: Batch = Batch { m0: 0, n: 0, onset: [0; 10], low: [0; 10], rng: 0x1d2c_3b4a, next_ms: 0 };

/// One microphone hop on its way to the beat: replaced by the click track if one is on, and
/// logged. Loop task.
pub fn hop(m: i64, onset: f32, low: f32, level: f32) -> (f32, f32, f32) {
    // SAFETY: the loop task's.
    let b = unsafe { &mut *addr_of_mut!(BATCH) };
    let bpm = SYNTH.load(Ordering::Relaxed);
    let (o, l, lv) = if bpm > 0 {
        b.rng ^= b.rng << 13;
        b.rng ^= b.rng >> 17;
        b.rng ^= b.rng << 5;
        let noise = (b.rng >> 24) as f32 / 1000.0;
        // Every board computes the same clicks from mesh time, as they would hear one speaker.
        let at = m.rem_euclid(6_000_000_000 / bpm as i64);
        if at < 10_000 { (6.0 + noise, 5.0 + noise, 0.5) } else { (noise, noise, 0.5) }
    } else {
        (onset, low, level)
    };
    if !on() {
        b.n = 0;
        return (o, l, lv);
    }
    if b.n > 0 && (m - b.m0 - b.n as i64 * 10_000).abs() > 5_000 {
        flush(b, lv);
    }
    if b.n == 0 {
        b.m0 = m;
    }
    b.onset[b.n] = (o * 256.0).clamp(0.0, 65535.0) as u16;
    b.low[b.n] = (l * 256.0).clamp(0.0, 65535.0) as u16;
    b.n += 1;
    if b.n == 10 {
        flush(b, lv);
    }
    (o, l, lv)
}

fn flush(b: &mut Batch, level: f32) {
    let mut w = Line::new();
    let off = super::beat_ffi::mesh_time_us(0);
    let _ = write!(w, "@O {} {} ", b.m0, off);
    for v in &b.onset[..b.n] {
        let _ = write!(w, "{v:04x}");
    }
    let _ = w.write_str(" ");
    for v in &b.low[..b.n] {
        let _ = write!(w, "{v:04x}");
    }
    let _ = write!(w, " {}", k(level, 1000.0));
    b.n = 0;
    w.send();
}

/// A beat packet heard (`from`) or sent (None).
pub fn packet(from: Option<u16>, body: &[u8]) {
    if !on() {
        return;
    }
    let t = raw_mono_us();
    let mut w = Line::new();
    let _ = match from {
        Some(f) => write!(w, "@R {t} {} {f:04x} ", super::beat_ffi::mesh_time_us(t)),
        None => write!(w, "@T {t} {} ", super::beat_ffi::mesh_time_us(t)),
    };
    w.hex(body);
    w.send();
}

/// Every loop pass: keep the microphone on while the mesh is, and four times a second the
/// beat's inside.
#[no_mangle]
pub extern "C" fn lm_lab_tick(now_ms: u32, mesh_on: bool) {
    if MIC_ON.load(Ordering::Relaxed) && mesh_on {
        super::audio_ffi::note_use();
    }
    // SAFETY: the loop task's.
    let b = unsafe { &mut *addr_of_mut!(BATCH) };
    if !on() || (now_ms.wrapping_sub(b.next_ms) as i32) < 0 {
        return;
    }
    b.next_ms = now_ms.wrapping_add(250);
    let t = raw_mono_us();
    super::beat_ffi::lab_view(|n, off, dropped| {
        let d = n.debug_view(t + off);
        let (oct, out) = n.votes();
        let s = d.stats;
        let mut w = Line::new();
        let _ = write!(
            w,
            "@B {t} {} {:04x} {} {} {} {} | {} {} | {} {} {} {} | {} {} {} | {} {} | {} {} | {} {} {} {} | {oct} {out} {} {} {} {} {dropped}",
            d.t, d.me, d.mesh as u8, d.solo as u8, d.mic as u8, d.live_peers,
            k(d.consensus_bpm, 100.0), k(d.coherence, 1000.0),
            k(d.own_bpm, 100.0), k(d.own_conf, 1000.0), k(d.own_tc, 1000.0), k(d.own_pc, 1000.0),
            k(d.pool_bpm, 100.0), k(d.pool_conf, 1000.0), d.pool_streams,
            k(d.ev_bpm, 100.0), k(d.ev_conf, 1000.0),
            k(d.osc_bpm, 100.0), k(d.osc_conf, 1000.0),
            k(d.out_bpm, 100.0), k(d.out_phase, 1000.0), d.out_count, k(d.out_conf, 1000.0),
            s.octave_switches, s.counter_jumps, s.adoptions, s.clock_steps,
        );
        w.send();
        for c in n.pool.active() {
            let mut w = Line::new();
            let _ = write!(
                w, "@S {t} {:04x} {} {} {} {} {}",
                c.node, c.own as u8, c.quality, k(c.weight, 1000.0), k(c.rho, 1000.0), k(c.shift, 1000.0),
            );
            w.send();
        }
        for p in &d.peers[..d.n_peers as usize] {
            let mut w = Line::new();
            let _ = write!(
                w, "@P {t} {:04x} {} {} {} {} {} {} {}",
                p.node, p.age_ms, k(p.osc_bpm, 100.0), k(p.osc_conf, 1000.0), k(p.ev_bpm, 100.0), k(p.ev_conf, 1000.0),
                k(p.phase_diff, 1000.0), p.count_diff,
            );
            w.send();
        }
    });
}

/// The render task: the beat at this frame, `out` = {phase x 1000, count, period µs}, `off`
/// the mesh offset. False without a beat.
///
/// # Safety
/// `out` points at 3 u32, `off` at an i64.
#[no_mangle]
pub unsafe extern "C" fn lm_lab_frame(out: *mut u32, off: *mut i64) -> bool {
    let Some(o) = super::beat_ffi::frame_out() else { return false };
    if o.bpm < 1.0 {
        return false;
    }
    *out = (o.phase * 1000.0) as u32;
    *out.add(1) = o.count;
    *out.add(2) = (60e6 / o.bpm) as u32;
    *off = super::beat_ffi::frame_off().unwrap_or(0);
    true
}

/// Up to 100 ms of microphone samples as a line or more; false when nothing streams.
#[no_mangle]
pub extern "C" fn lm_lab_pcm(on: i32) -> bool {
    if on >= 0 {
        return super::audio_ffi::pcm_enable(on != 0);
    }
    super::audio_ffi::lab_pcm(|first, m, s| {
        for (i, c) in s.chunks(160).enumerate() {
            let mut w = Line::new();
            let _ = write!(w, "@A {} {} ", m + i as i64 * 10_000, first.wrapping_add(160 * i as u32));
            w.hex(c);
            w.send();
        }
    })
}

/// `what`: 0 the data log, 1 the microphone, 2 the click track (BPM x 100, 0 off).
#[no_mangle]
pub extern "C" fn lm_lab_set(what: u32, v: u32) {
    match what {
        0 => LOG.store(v != 0, Ordering::Relaxed),
        1 => MIC_ON.store(v != 0, Ordering::Relaxed),
        _ => SYNTH.store(v, Ordering::Relaxed),
    }
}
#[no_mangle]
pub extern "C" fn lm_lab_synth() -> u32 {
    SYNTH.load(Ordering::Relaxed)
}
