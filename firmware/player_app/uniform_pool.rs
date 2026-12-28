//! The uniform pool (docs/design/sensor-core.md §Effects): named live values
//! that producers publish and effects consume as ordinary uniforms, bound BY
//! NAME. An effect that declares `uniform vec4 imu_quat;` gets the fused
//! orientation written into that uniform every frame while a sensor is
//! running; without a sensor the uniform keeps its default / UI value, so the
//! same effect previews (and can be driven by hand) with no hardware.
//!
//! Producers:
//! - the native sensor core (sensor_ffi.rs): the fixed `imu_*` entries below,
//!   computed per frame from the seqlocked snapshot, and only when bound;
//! - the wall clock (clock_ffi.rs): the fixed `clock*` entries, local time
//!   from the loop task's cache extrapolated per frame, only when bound;
//! - topics (docs/design/mesh-messaging.md): a uniform declared `: topic "imu/quat"` binds
//!   to that topic. The native sensor's entries answer to `imu/*` topics; any other topic is
//!   a dynamic entry, created at bind time for every topic a loaded effect subscribes to,
//!   and filled from the mesh (mesh_ffi.rs posts into a latest-value mailbox drained at the
//!   frame boundary, like OSC) or by a local driver export named after the topic;
//! - the microphone (audio_ffi.rs): the fixed `audio_*` entries, the newest
//!   10 ms hop's features, while audio is live;
//! - the beat (beat_ffi.rs, docs/design/beat-mesh.md): the fixed `audio_beat*`
//!   entries, the mesh-agreed beat clock evaluated at the frame's mesh time,
//!   only when bound;
//! - dynamic entries published by name (`publish`) — the hook the on-device
//!   driver VM's exports use (FUG-107), so a VM-driven sensor lands in the
//!   same pool.
//!
//! Binding happens off the render path: at effect load (`bind`, loop task) and
//! when a NEW dynamic name appears (`publish` rebinds). The render task's
//! per-frame `apply` is a short loop of slot writes; with nothing bound it is
//! one branch. Everything runs under the player mutex like the rest of ffi.rs.

use core::ptr::{addr_of, addr_of_mut};
use core::sync::atomic::{fence, AtomicBool, AtomicU32, Ordering};

use ledmapper_fx_vm::Program;
use ledmapper_osc as osc;
use ledmapper_sensor::math::Quat;

use super::{audio_ffi, beat_ffi, clock_ffi, deck, fx_set_uniform, sensor_ffi, N_DECKS};

/// Pool entries: the fixed sensor names + up to 8 dynamic ones (one driver's
/// exports, and the topics the loaded effects subscribe to; each dynamic entry is
/// ~104 B of static RAM: up to a mat4).
pub const POOL_CAP: usize = FIXED + 8;
/// Bound uniforms per deck.
pub const MAX_BIND: usize = 12;
const NAME_MAX: usize = osc::MAX_NAME;
/// Floats per entry: up to a mat4 (the P4 tracker's poses), like any uniform (osc::MAX_WIDTH).
const VALS_MAX: usize = osc::MAX_WIDTH;

/// The native sensor core's entries: (uniform name, width). Units are chosen
/// for effects: accelerations in g (1.0 = gravity), angles in radians, and
/// vectors in the MAP frame effects already use for `led.pos` (+Y up) — the
/// sensor core's z-up fixture frame is rotated -90° about x on the way in
/// (x, y, z) -> (x, z, -y). Yaw between the sensor and the map is the mount
/// calibration's job (identity until set; see the design doc).
pub const SENSOR_ENTRIES: [(&str, u8); 12] = [
    // Fixture->world orientation, (w, x, y, z), map axes (+Y up).
    ("imu_quat", 4),
    // (roll, pitch, yaw) radians, aerospace Z-Y-X about the sensor core's
    // z-up axes (yaw = heading about vertical). With a calibrated magnetometer
    // (imu_heading_valid) yaw 0 is magnetic north; without one yaw drifts.
    ("imu_euler", 3),
    // Unit vector pointing DOWN, fixture frame: dot(led.pos, imu_gravity) > 0
    // on the floor-side LEDs.
    ("imu_gravity", 3),
    // Gravity-removed acceleration, world frame, g.
    ("imu_lin_accel", 3),
    // Raw (calibrated) accel, fixture frame, g — 1.0 up at rest.
    ("imu_accel", 3),
    // Angular rate, fixture frame, rad/s.
    ("imu_gyro", 3),
    // Shake level 0..1.
    ("imu_shake", 1),
    // Tap counter (increments per tap; compare to the last value in update()).
    ("imu_tap", 1),
    // Shake-episode counter.
    ("imu_shake_count", 1),
    // 1 while a calibrated magnetometer holds yaw to magnetic north, else 0.
    ("imu_heading_valid", 1),
    // Height above the first barometer reading since boot, metres.
    ("baro_alt", 1),
    // Barometric pressure, hPa (0 without a barometer).
    ("baro_pressure", 1),
];

/// The wall clock's entries (docs/design/wall-clock.md), LOCAL time in the
/// lamp's zone. Written only while the clock is valid, except `clock_valid`
/// (always), so an effect previews with its UI values on an unset lamp.
pub const CLOCK_ENTRIES: [(&str, u8); 4] = [
    // (hour 0-23, minute 0-59, second 0-59.999, weekday 0-6 with Sunday = 0).
    ("clock", 4),
    // Local seconds since midnight / 86400: 0..1 over the day (smooth daylight curves).
    ("clock_day", 1),
    // (year, month 1-12, day 1-31).
    ("clock_date", 3),
    // 1 while the wall clock is set, 0 while it is not.
    ("clock_valid", 1),
];

/// Topic aliases of the native sensor's entries (docs/design/mesh-messaging.md §2.2):
/// `uniform vec4 q : topic "imu/quat"` reads this fixture's own IMU when one is running,
/// else the same topic heard on the mesh (a hand-held "magic rock").
pub const SENSOR_TOPICS: [(&str, usize); 9] = [
    ("imu/quat", 0),
    ("imu/euler", 1),
    ("imu/gravity", 2),
    ("imu/lin_accel", 3),
    ("imu/accel", 4),
    ("imu/gyro", 5),
    ("imu/shake", 6),
    ("imu/tap", 7),
    ("imu/shake_count", 8),
];
/// A topic's age (seconds) with no value yet.
pub const AGE_NONE: f32 = 1.0e6;
/// A local publication holds its topic against the mesh's copy for this long.
const LOCAL_HOLD_US: i64 = 1_000_000;
/// Floats in the IMU publisher's sample (`splanc_mesh::topic::imu::N_VALS`).
pub const IMU_VALS: usize = 16;
/// The microphone's entries (docs/design/audio.md §4), the newest hop's features.
/// Written only while audio is live (hops arriving), so an effect previews with its
/// UI values on a board without a mic. The beat tracker's `audio_bpm` /
/// `audio_beat_phase` / `audio_beat` / `audio_beat_conf` are its own (beat_mesh).
pub const AUDIO_ENTRIES: [(&str, u8); 6] = [
    // RMS level above the noise floor, AGC'd 0..1.
    ("audio_level", 1),
    // The hop's sample peak, AGC'd 0..1 (>= the level for real signals).
    ("audio_peak", 1),
    // 8 log-spaced bands 50 Hz..8 kHz, each AGC'd 0..1. There is no float[8]
    // uniform: declare `uniform mat4 audio_bands;` (columns 0 and 1 = bands 0-3,
    // 4-7) or use the two vec4 halves below.
    ("audio_bands", 8),
    // Onset strength 0..1: spectral flux over its recent peak.
    ("audio_onset", 1),
    // audio_bands 0-3 and 4-7 as vec4s.
    ("audio_bands_lo", 4),
    ("audio_bands_hi", 4),
];

/// The beat's entries (docs/design/beat-mesh.md): one beat clock that every fixture in
/// the room agrees on, pooled from every microphone in the mesh. Written while there is
/// a beat, except `audio_beat_conf` (always; 0 with none), so an effect previews with its
/// UI values on a fixture that hears nothing.
pub const BEAT_ENTRIES: [(&str, u8); 4] = [
    // Tempo, beats per minute.
    ("audio_bpm", 1),
    // 0..1 through the current beat, 0 on the beat.
    ("audio_beat_phase", 1),
    // Beat counter (increments on each beat, the same number on every fixture; compare
    // to the last value in update(), like imu_tap).
    ("audio_beat", 1),
    // Confidence 0..1 (fades when the music stops or the beat is lost).
    ("audio_beat_conf", 1),
];

const CLOCK0: usize = SENSOR_ENTRIES.len();
const AUDIO0: usize = CLOCK0 + CLOCK_ENTRIES.len();
const BEAT0: usize = AUDIO0 + AUDIO_ENTRIES.len();
/// Fixed entries (sensor + clock + audio + beat); dynamic ones follow.
const FIXED: usize = BEAT0 + BEAT_ENTRIES.len();

#[derive(Clone, Copy)]
struct Entry {
    name: [u8; NAME_MAX],
    name_len: u8,
    width: u8,
    vals: [f32; VALS_MAX],
    /// Dynamic entries: has a value been published since (re)creation.
    live: bool,
    /// Local µs (esp_timer) the value was produced (on its own fixture, via mesh time, for a
    /// mesh topic): a subscriber's `age`.
    at_us: i64,
    /// The publisher's mesh node id; 0 = this fixture.
    origin: u16,
    /// Created for a subscription (a topic-bound uniform), freed when no deck binds it.
    sub: bool,
}

const EMPTY: Entry = Entry {
    name: [0; NAME_MAX],
    name_len: 0,
    width: 0,
    vals: [0.0; VALS_MAX],
    live: false,
    at_us: 0,
    origin: 0,
    sub: false,
};

#[derive(Clone, Copy)]
struct Bind {
    entry: u8,
    slot: u16,
    width: u8,
    /// Write the entry's age (seconds) instead of its value (`: topic "x" age`).
    age: bool,
}

const NO_BIND: Bind = Bind { entry: 0, slot: 0, width: 0, age: false };

/// Dynamic entries only (fixed entries are implicit indices 0..FIXED).
static mut DYN: [Entry; POOL_CAP - FIXED] = [EMPTY; POOL_CAP - FIXED];
static mut DYN_LEN: usize = 0;
static mut BINDS: [[Bind; MAX_BIND]; N_DECKS] = [[NO_BIND; MAX_BIND]; N_DECKS];
static mut BIND_N: [u8; N_DECKS] = [0; N_DECKS];
/// Some deck has a pool binding: lm_fx_update checks this inline and only then
/// calls into the pool (keeps the no-binding frame free of pool code).
pub(crate) static mut ANY_BOUND: bool = false;
/// Any deck reads a sensor entry (gates the per-frame snapshot read).
static mut BINDS_SENSOR: [bool; N_DECKS] = [false; N_DECKS];
/// Any deck reads a clock entry (gates the loop task's refresh and the render read).
static mut BINDS_CLOCK: [bool; N_DECKS] = [false; N_DECKS];
/// A topic value from the mesh (or the mesh's topology), waiting for the frame boundary.
#[derive(Clone, Copy)]
struct Posted {
    name: [u8; NAME_MAX],
    name_len: u8,
    width: u8,
    vals: [f32; VALS_MAX],
    origin: u16,
    at_us: i64,
}
const NO_POST: Posted = Posted { name: [0; NAME_MAX], name_len: 0, width: 0, vals: [0.0; VALS_MAX], origin: 0, at_us: 0 };
/// The topic mailbox's size: the newest value of this many topics between two frames.
pub const MAILBOX: usize = 8;
/// Latest value per topic (mesh_ffi.rs posts on the loop task, the render task drains it
/// at the frame boundary). A try-lock, never a wait: a busy post is retried at the next
/// mesh tick, a busy drain at the next frame.
static MB_LOCK: AtomicBool = AtomicBool::new(false);
static mut MB: [Posted; MAILBOX] = [NO_POST; MAILBOX];
static mut MB_LEN: usize = 0;
/// The mesh went off: drop its values at the next drain (age reads [`AGE_NONE`]).
static FORGET_MESH: AtomicBool = AtomicBool::new(false);
/// Mailbox counters (console `MESH TOPICS`): posted, replaced in place, dropped full.
/// Per deck, what its topic-bound uniforms read from the mesh ([`lm_topic_reads`]).
static TOPIC_READS: [AtomicU32; N_DECKS] = [const { AtomicU32::new(0) }; N_DECKS];
static MB_POSTED: AtomicU32 = AtomicU32::new(0);
static MB_FULL: AtomicU32 = AtomicU32::new(0);

/// Topics this fixture publishes from local drivers (an export named `a/b`), for the mesh to
/// send (`lm_topic_local`). A seqlock: written under the player mutex (publish), read by the
/// mesh tick.
#[derive(Clone, Copy)]
struct Out {
    name: [u8; NAME_MAX],
    name_len: u8,
    width: u8,
    vals: [f32; VALS_MAX],
    /// Bumped on every publish (the mesh sends on change).
    gen: u32,
}
const NO_OUT: Out = Out { name: [0; NAME_MAX], name_len: 0, width: 0, vals: [0.0; VALS_MAX], gen: 0 };
/// Locally published topics tracked for the mesh.
pub const OUT_CAP: usize = 4;
static OUT_SEQ: AtomicU32 = AtomicU32::new(0);
static mut OUT: [Out; OUT_CAP] = [NO_OUT; OUT_CAP];
static mut OUT_LEN: usize = 0;
/// Any deck reads an audio entry (gates the render read).
static mut BINDS_AUDIO: [bool; N_DECKS] = [false; N_DECKS];
/// Any deck reads a beat entry (gates the render read).
static mut BINDS_BEAT: [bool; N_DECKS] = [false; N_DECKS];

/// Some deck binds a `clock*` uniform (the loop task keeps the clock cache fresh).
pub(crate) fn clock_bound() -> bool {
    // SAFETY: written on the loop task under the mutex, like every reader.
    unsafe { (*addr_of!(BINDS_CLOCK)).iter().any(|&b| b) }
}

fn entry_name(i: usize) -> &'static [u8] {
    if i < CLOCK0 {
        SENSOR_ENTRIES[i].0.as_bytes()
    } else if i < AUDIO0 {
        CLOCK_ENTRIES[i - CLOCK0].0.as_bytes()
    } else if i < BEAT0 {
        AUDIO_ENTRIES[i - AUDIO0].0.as_bytes()
    } else if i < FIXED {
        BEAT_ENTRIES[i - BEAT0].0.as_bytes()
    } else {
        // SAFETY: names are only mutated on the loop task under the mutex.
        unsafe {
            let e = &(*addr_of!(DYN))[i - FIXED];
            core::slice::from_raw_parts(e.name.as_ptr(), e.name_len as usize)
        }
    }
}

fn entry_width(i: usize) -> u8 {
    if i < CLOCK0 {
        SENSOR_ENTRIES[i].1
    } else if i < AUDIO0 {
        CLOCK_ENTRIES[i - CLOCK0].1
    } else if i < BEAT0 {
        AUDIO_ENTRIES[i - AUDIO0].1
    } else if i < FIXED {
        BEAT_ENTRIES[i - BEAT0].1
    } else {
        unsafe { (*addr_of!(DYN))[i - FIXED].width }
    }
}

unsafe fn entries() -> usize {
    FIXED + DYN_LEN
}

/// (Re)bind deck `d`'s uniforms to pool entries by name. Called at effect load
/// (with the loaded manifest) and after a new dynamic entry appears.
///
/// # Safety
/// Loop task, under the player mutex (builds a ~0.9 KB PortTable on the stack).
pub(crate) unsafe fn bind(d: usize, manifest: &[u8]) {
    if d >= N_DECKS {
        return;
    }
    free_unbound_subs(d, manifest);
    let table = osc::parse_manifest(manifest);
    let mut n = 0usize;
    let mut sensor = false;
    let mut clock = false;
    let binds = &mut (*addr_of_mut!(BINDS))[d];
    let mut audio = false;
    let mut beat = false;
    for i in 0..entries() {
        if n >= MAX_BIND {
            break;
        }
        let Ok(name) = core::str::from_utf8(entry_name(i)) else { continue };
        if let Some(port) = table.resolve(name) {
            let w = port.width.min(entry_width(i));
            if w == 0 {
                continue;
            }
            binds[n] = Bind { entry: i as u8, slot: port.slot, width: w, age: false };
            n += 1;
            sensor |= i < CLOCK0;
            clock |= (CLOCK0..AUDIO0).contains(&i);
            audio |= (AUDIO0..BEAT0).contains(&i);
            beat |= (BEAT0..FIXED).contains(&i);
        }
    }
    // Topic-bound uniforms (`: topic "imu/quat"`): this fixture's own sensor when one is
    // running, else a dynamic entry of that name, created now if new (so a mesh value lands
    // in it without a rebind on the render task).
    let own_sensor = sensor_ffi::running_snapshot().is_some();
    let mut reads = 0u32;
    osc::for_each_topic(manifest, |tp| {
        if n >= MAX_BIND {
            return;
        }
        let t = tp.topic.as_bytes();
        let fixed = SENSOR_TOPICS.iter().find(|(nm, _)| nm.as_bytes() == t).map(|&(_, i)| i);
        // Read from the mesh (the own running sensor answers `imu/*` itself).
        if !(fixed.is_some() && own_sensor) {
            reads |= match t {
                b"mesh/peers" => 2,
                b"mesh/nearest" => 4,
                _ => 1,
            };
        }
        let i = match fixed {
            Some(i) if own_sensor => Some(i),
            _ => dynamic_index(t).or_else(|| create_dynamic(t, if tp.age { 1 } else { tp.width })),
        };
        let Some(i) = i else { return };
        let w = if tp.age {
            1
        } else if i >= FIXED {
            // A dynamic entry holds up to a mat4: it takes the subscriber's width.
            let e = &mut (*addr_of_mut!(DYN))[i - FIXED];
            e.width = e.width.max(tp.width);
            tp.width
        } else {
            tp.width.min(entry_width(i))
        };
        binds[n] = Bind { entry: i as u8, slot: tp.slot, width: w, age: tp.age };
        n += 1;
        sensor |= i < CLOCK0;
    });
    (*addr_of_mut!(BIND_N))[d] = n as u8;
    TOPIC_READS[d].store(reads, Ordering::Relaxed);
    (*addr_of_mut!(BINDS_SENSOR))[d] = sensor;
    (*addr_of_mut!(BINDS_CLOCK))[d] = clock;
    (*addr_of_mut!(BINDS_AUDIO))[d] = audio;
    (*addr_of_mut!(BINDS_BEAT))[d] = beat;
    if clock {
        // The first frame sees the current time, not a stale or empty cache.
        clock_ffi::pool_refresh();
    }
    ANY_BOUND = (*addr_of!(BIND_N)).iter().any(|&k| k > 0);
}

/// The pool index of the dynamic entry named `name`.
unsafe fn dynamic_index(name: &[u8]) -> Option<usize> {
    let dyn_ = &*addr_of!(DYN);
    dyn_[..DYN_LEN].iter().position(|e| &e.name[..e.name_len as usize] == name).map(|k| FIXED + k)
}

/// A free dynamic slot (a freed one first, else a new one at the end). None when full.
unsafe fn free_slot() -> Option<usize> {
    let dyn_ = &*addr_of!(DYN);
    if let Some(k) = dyn_[..DYN_LEN].iter().position(|e| e.name_len == 0) {
        return Some(k);
    }
    if DYN_LEN >= POOL_CAP - FIXED {
        return None;
    }
    DYN_LEN += 1;
    Some(DYN_LEN - 1)
}

/// A new, not-yet-live subscription entry (no rebind: the caller binds it). None when full.
unsafe fn create_dynamic(name: &[u8], width: u8) -> Option<usize> {
    if name.is_empty() || name.len() > NAME_MAX {
        return None;
    }
    let k = free_slot()?;
    let e = &mut (*addr_of_mut!(DYN))[k];
    *e = EMPTY;
    e.name[..name.len()].copy_from_slice(name);
    e.name_len = name.len() as u8;
    e.width = width.clamp(1, VALS_MAX as u8);
    e.sub = true;
    Some(FIXED + k)
}

/// Before deck `d` rebinds: free the subscription entries neither its new program nor another
/// deck binds (unless this fixture publishes them itself), so effect after effect never fills the pool with topics
/// nobody reads any more. Freed slots keep their index (other decks' bindings stay valid).
unsafe fn free_unbound_subs(d: usize, manifest: &[u8]) {
    let dyn_ = &mut *addr_of_mut!(DYN);
    for k in 0..DYN_LEN {
        let e = &dyn_[k];
        if !e.sub || e.name_len == 0 || (e.live && e.origin == 0) {
            continue;
        }
        // Still wanted by this deck's (new) program: keep it, and its last value.
        let mut wanted = false;
        osc::for_each_topic(manifest, |tp| wanted |= tp.topic.as_bytes() == &e.name[..e.name_len as usize]);
        if wanted {
            continue;
        }
        let idx = (FIXED + k) as u8;
        let bound_elsewhere = (0..N_DECKS)
            .filter(|&o| o != d)
            .any(|o| (*addr_of!(BINDS))[o][..(*addr_of!(BIND_N))[o] as usize].iter().any(|b| b.entry == idx));
        if !bound_elsewhere {
            dyn_[k] = EMPTY;
        }
    }
}

/// Rebind every loaded deck against its resident manifest.
unsafe fn rebind_all() {
    for d in 0..N_DECKS {
        let Some(p) = deck(d) else { continue };
        if (*p).len == 0 {
            continue;
        }
        let bytes = &(*p).bytes[..(*p).len];
        if let Ok(prog) = Program::parse(bytes) {
            bind(d, prog.manifest);
        }
    }
}

/// Publish a dynamic entry (a VM driver export). A new name allocates an entry
/// and rebinds the decks; returns false when the pool is full or the name is
/// unusable. Width = vals.len() (1..4).
///
/// # Safety
/// Loop task, under the player mutex.
/// A dynamic entry's first value (a driver export such as a trigger counter),
/// None until it has been published.
pub(crate) unsafe fn dynamic_value(name: &[u8]) -> Option<f32> {
    let dyn_ = &*addr_of!(DYN);
    dyn_[..DYN_LEN]
        .iter()
        .find(|e| e.live && &e.name[..e.name_len as usize] == name)
        .map(|e| e.vals[0])
}

pub(crate) unsafe fn publish(name: &[u8], vals: &[f32]) -> bool {
    if name.is_empty() || name.len() > NAME_MAX || vals.is_empty() || vals.len() > VALS_MAX {
        return false;
    }
    let dyn_ = &mut *addr_of_mut!(DYN);
    let mut found = None;
    for (i, e) in dyn_[..DYN_LEN].iter().enumerate() {
        if &e.name[..e.name_len as usize] == name {
            found = Some(i);
            break;
        }
    }
    let i = match found {
        Some(i) => i,
        None => {
            if (0..FIXED).any(|i| entry_name(i) == name) {
                return false;
            }
            let Some(k) = publish_new(name, vals.len() as u8) else { return false };
            k
        }
    };
    let dyn_ = &mut *addr_of_mut!(DYN);
    let e = &mut dyn_[i];
    e.vals[..vals.len()].copy_from_slice(vals);
    e.width = e.width.max(vals.len() as u8);
    e.live = true;
    e.at_us = clock_ffi::raw_mono_us();
    e.origin = 0;
    if name.contains(&b'/') {
        out_publish(name, vals);
    }
    true
}

/// `publish`'s first value for `name` (not a fixed entry's): a new dynamic entry, or `None`
/// with the pool full.
///
/// Out of line, like [`out_publish`]: `publish` is pinned in the per-frame `flash-first` block
/// (ld/esp32c6_iram_to_flash.txt) and runs this once per name, never per frame.
#[inline(never)]
unsafe fn publish_new(name: &[u8], width: u8) -> Option<usize> {
    let k = free_slot()?;
    let e = &mut (*addr_of_mut!(DYN))[k];
    *e = EMPTY;
    e.name[..name.len()].copy_from_slice(name);
    e.name_len = name.len() as u8;
    e.width = width;
    rebind_all();
    Some(k)
}

/// A local topic publication (a driver export named `a/b`) for the mesh to send.
///
/// Out of line, and not under `publish`'s `flash-first` pin (ld/esp32c6_iram_to_flash.txt): the
/// pinned frame block must not grow for a path only a topic-publishing driver takes.
#[inline(never)]
#[cold]
unsafe fn out_publish(name: &[u8], vals: &[f32]) {
    let out = &mut *addr_of_mut!(OUT);
    let k = match out[..OUT_LEN].iter().position(|o| &o.name[..o.name_len as usize] == name) {
        Some(k) => k,
        None if OUT_LEN < OUT_CAP => {
            OUT_LEN += 1;
            OUT_LEN - 1
        }
        None => return,
    };
    let seq = OUT_SEQ.load(Ordering::Relaxed);
    OUT_SEQ.store(seq.wrapping_add(1), Ordering::Relaxed);
    fence(Ordering::Release);
    let o = &mut out[k];
    o.name[..name.len()].copy_from_slice(name);
    o.name_len = name.len() as u8;
    o.width = vals.len() as u8;
    o.vals[..vals.len()].copy_from_slice(vals);
    o.gen = o.gen.wrapping_add(1);
    fence(Ordering::Release);
    OUT_SEQ.store(seq.wrapping_add(2), Ordering::Release);
}

/// The driver went (removed, or replaced by another): drop its exports and rebind. A topic
/// subscription stays, with the value the mesh or a control (set_topic) gave it: replacing
/// the driver used to wipe it, so a subscriber showed its UI value until the next set.
/// A value this fixture's old driver published is no longer live.
///
/// # Safety
/// Loop task, under the player mutex.
pub(crate) unsafe fn clear_dynamic() {
    let dyn_ = &mut *addr_of_mut!(DYN);
    for e in dyn_[..DYN_LEN].iter_mut() {
        if !e.sub {
            *e = EMPTY;
        } else if e.origin == 0 {
            e.live = false;
        }
    }
    while DYN_LEN > 0 && dyn_[DYN_LEN - 1].name_len == 0 {
        DYN_LEN -= 1;
    }
    let seq = OUT_SEQ.load(Ordering::Relaxed);
    OUT_SEQ.store(seq.wrapping_add(1), Ordering::Relaxed);
    fence(Ordering::Release);
    OUT_LEN = 0;
    fence(Ordering::Release);
    OUT_SEQ.store(seq.wrapping_add(2), Ordering::Release);
    rebind_all();
}

/// Write every bound, live pool value into its deck's uniforms for this frame.
/// Render task, under the player mutex, before the decks' update(); called only
/// when [`ANY_BOUND`].
///
/// # Safety
/// See module doc.
#[cold]
#[inline(never)]
pub(crate) unsafe fn apply_frame() {
    let n = *addr_of!(BIND_N);
    if n.iter().all(|&k| k == 0) {
        return;
    }
    let need_sensor = (*addr_of!(BINDS_SENSOR)).iter().any(|&b| b);
    let snap = if need_sensor { sensor_ffi::running_snapshot() } else { None };
    let need_clock = (*addr_of!(BINDS_CLOCK)).iter().any(|&b| b);
    let clk = if need_clock { clock_ffi::pool_frame() } else { None };
    drain_topics();
    let now = clock_ffi::raw_mono_us();
    let need_audio = (*addr_of!(BINDS_AUDIO)).iter().any(|&b| b);
    let hop = if need_audio { audio_ffi::live_hop() } else { None };
    let need_beat = (*addr_of!(BINDS_BEAT)).iter().any(|&b| b);
    let beat = if need_beat { beat_ffi::frame_out() } else { None };
    for d in 0..N_DECKS {
        for b in &(*addr_of!(BINDS))[d][..n[d] as usize] {
            let i = b.entry as usize;
            let mut v = [0.0f32; VALS_MAX];
            if b.age {
                v[0] = if i < CLOCK0 {
                    if snap.is_some() { 0.0 } else { AGE_NONE }
                } else if i >= FIXED {
                    let e = &(*addr_of!(DYN))[i - FIXED];
                    if e.live { (now.saturating_sub(e.at_us)).max(0) as f32 * 1e-6 } else { AGE_NONE }
                } else {
                    0.0
                };
                fx_set_uniform(d, b.slot as u32, &v[..1]);
                continue;
            }
            if (BEAT0..FIXED).contains(&i) {
                match (i - BEAT0, beat.as_ref()) {
                    (3, b) => v[0] = b.map_or(0.0, |b| b.conf),
                    (_, None) => continue,
                    (0, Some(b)) => v[0] = b.bpm,
                    (1, Some(b)) => v[0] = b.phase,
                    (_, Some(b)) => v[0] = b.count as f32,
                }
            } else if (AUDIO0..BEAT0).contains(&i) {
                let Some(h) = hop.as_ref() else { continue };
                match i - AUDIO0 {
                    0 => v[0] = h.level,
                    1 => v[0] = h.peak,
                    2 => v[..8].copy_from_slice(&h.bands),
                    3 => v[0] = h.onset,
                    4 => v[..4].copy_from_slice(&h.bands[..4]),
                    _ => v[..4].copy_from_slice(&h.bands[4..]),
                }
            } else if (CLOCK0..AUDIO0).contains(&i) {
                match (i - CLOCK0, clk.as_ref()) {
                    (3, c) => v[0] = c.is_some() as u8 as f32,
                    (_, None) => continue,
                    (0, Some(c)) => v[..4].copy_from_slice(&c.0),
                    (1, Some(c)) => v[0] = c.1,
                    (_, Some(c)) => v[..3].copy_from_slice(&c.2),
                }
            } else if i < CLOCK0 {
                let Some(s) = snap.as_ref() else { continue };
                let g = 1.0 / ledmapper_sensor::math::GRAVITY;
                match i {
                    0 => v[..4].copy_from_slice(&quat_to_map(s.quat)),
                    1 => v[..3].copy_from_slice(&Quat::from_array(s.quat).to_euler()),
                    2 => v[..3].copy_from_slice(&to_map(s.gravity, 1.0)),
                    3 => v[..3].copy_from_slice(&to_map(s.linear_accel, g)),
                    4 => v[..3].copy_from_slice(&to_map(s.accel, g)),
                    5 => v[..3].copy_from_slice(&to_map(s.gyro, 1.0)),
                    6 => v[0] = s.shake,
                    7 => v[0] = s.tap_count as f32,
                    8 => v[0] = s.shake_count as f32,
                    9 => v[0] = (s.mag_state >= 2) as u8 as f32,
                    10 => v[0] = s.baro_alt_m,
                    _ => v[0] = s.pressure_pa * 0.01,
                }
            } else {
                let e = &(*addr_of!(DYN))[i - FIXED];
                if !e.live {
                    continue;
                }
                v = e.vals;
            }
            fx_set_uniform(d, b.slot as u32, &v[..b.width as usize]);
        }
    }
}

// -- topics (mesh_ffi.rs, splanc_mesh::topic; docs/design/mesh-messaging.md) ------------

/// This fixture's running IMU as the IMU publisher's floats (`splanc_mesh::topic::imu`, the
/// map frame and units the `imu_*` uniforms use) into `out`. Returns the count written
/// ([`IMU_VALS`]), or 0 with no sensor running (or `cap` too small). Lock-free (the
/// snapshot's seqlock): the mesh tick calls it at its send rate.
///
/// # Safety
/// `out` points at `cap` floats.
#[no_mangle]
pub unsafe extern "C" fn lm_topic_imu_sample(out: *mut f32, cap: u32) -> u32 {
    if out.is_null() || (cap as usize) < IMU_VALS {
        return 0;
    }
    let Some(s) = sensor_ffi::running_snapshot() else { return 0 };
    let g = 1.0 / ledmapper_sensor::math::GRAVITY;
    let o = core::slice::from_raw_parts_mut(out, IMU_VALS);
    o[0..4].copy_from_slice(&quat_to_map(s.quat));
    o[4..7].copy_from_slice(&to_map(s.gravity, 1.0));
    o[7..10].copy_from_slice(&to_map(s.linear_accel, g));
    o[10..13].copy_from_slice(&to_map(s.gyro, 1.0));
    o[13] = s.shake;
    o[14] = s.tap_count as f32;
    o[15] = s.shake_count as f32;
    IMU_VALS as u32
}

/// Post a topic value (`n` floats, produced at local `at_us`, by mesh node `origin`; 0 = this
/// fixture, such as the mesh's own topology topics) for the next frame. Latest value per
/// topic; a full mailbox drops the value (counted). Returns false when the mailbox was busy
/// (the render task draining it): the caller retries at its next tick.
///
/// # Safety
/// Loop task; `name` and `vals` point at `name_len` bytes and `n` floats.
#[no_mangle]
pub unsafe extern "C" fn lm_topic_post(name: *const u8, name_len: usize, vals: *const f32, n: usize, origin: u16, at_us: i64) -> bool {
    if name.is_null() || vals.is_null() || name_len == 0 || name_len > NAME_MAX || n == 0 || n > VALS_MAX {
        return true;
    }
    let name = core::slice::from_raw_parts(name, name_len);
    let v = core::slice::from_raw_parts(vals, n);
    if v.iter().any(|x| !x.is_finite()) {
        return true;
    }
    if MB_LOCK.compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed).is_err() {
        return false;
    }
    let mb = &mut *addr_of_mut!(MB);
    let k = match mb[..MB_LEN].iter().position(|p| &p.name[..p.name_len as usize] == name) {
        Some(k) => Some(k),
        None if MB_LEN < MAILBOX => {
            MB_LEN += 1;
            Some(MB_LEN - 1)
        }
        None => None,
    };
    match k {
        Some(k) => {
            let p = &mut mb[k];
            p.name[..name_len].copy_from_slice(name);
            p.name_len = name_len as u8;
            p.width = n as u8;
            p.vals[..n].copy_from_slice(v);
            p.origin = origin;
            p.at_us = at_us;
            MB_POSTED.fetch_add(1, Ordering::Relaxed);
        }
        None => {
            MB_FULL.fetch_add(1, Ordering::Relaxed);
        }
    }
    MB_LOCK.store(false, Ordering::Release);
    true
}

/// What the loaded effects read from the mesh (mesh_topic.rs: no topic state, and no
/// neighbour topics, without a reader): bit 0 a mesh topic, bit 1 `mesh/peers`, bit 2
/// `mesh/nearest` (the neighbour topics; local, never sent). The fixture's own running
/// sensor answering `imu/*` is not a mesh read.
#[no_mangle]
pub extern "C" fn lm_topic_reads() -> u32 {
    TOPIC_READS.iter().fold(0, |a, r| a | r.load(Ordering::Relaxed))
}

/// The mailbox's counters since boot (console `MESH TOPICS`): values posted, values dropped
/// on a full mailbox.
///
/// # Safety
/// Two writable u32s.
#[no_mangle]
pub unsafe extern "C" fn lm_topic_mb_stats(posted: *mut u32, full: *mut u32) {
    if !posted.is_null() {
        *posted = MB_POSTED.load(Ordering::Relaxed);
    }
    if !full.is_null() {
        *full = MB_FULL.load(Ordering::Relaxed);
    }
}

/// The mesh went off: its topic values stop being current (their age reads [`AGE_NONE`]; the
/// uniforms hold the last values, as the local `imu_*` do when a sensor stops).
#[no_mangle]
pub extern "C" fn lm_topic_forget_mesh() {
    FORGET_MESH.store(true, Ordering::Release);
}

/// Locally published topic `k` (a driver export named `a/b`) for the mesh to send: its name
/// into `name` (`NAME_MAX` bytes), its values into `vals` (`VALS_MAX` floats), and its
/// publication counter into `gen` (the mesh sends on change). Returns the width, 0 past the
/// last (or when a publish raced the read: the caller tries again at its next tick).
///
/// # Safety
/// Any task (a seqlock read); the pointers hold `NAME_MAX` bytes / `VALS_MAX` floats / 1 u32.
#[no_mangle]
pub unsafe extern "C" fn lm_topic_local(k: u32, name: *mut u8, name_len: *mut u8, vals: *mut f32, gen: *mut u32) -> u32 {
    let s1 = OUT_SEQ.load(Ordering::Acquire);
    if s1 & 1 != 0 || k as usize >= core::ptr::read_volatile(addr_of!(OUT_LEN)) {
        return 0;
    }
    let o = core::ptr::read_volatile(addr_of!(OUT[k as usize]));
    fence(Ordering::Acquire);
    if OUT_SEQ.load(Ordering::Relaxed) != s1 {
        return 0;
    }
    core::ptr::copy_nonoverlapping(o.name.as_ptr(), name, NAME_MAX);
    *name_len = o.name_len;
    core::ptr::copy_nonoverlapping(o.vals.as_ptr(), vals, VALS_MAX);
    *gen = o.gen;
    o.width as u32
}

/// Move the mailbox into the pool (render task, under the player mutex, at the frame
/// boundary). A topic no loaded effect subscribes to has no entry and is dropped here; a
/// fresh local publication of the same topic wins over the mesh's copy.
unsafe fn drain_topics() {
    let forget = FORGET_MESH.swap(false, Ordering::Acquire);
    let dyn_ = &mut *addr_of_mut!(DYN);
    if forget {
        for e in dyn_[..DYN_LEN].iter_mut().filter(|e| e.origin != 0) {
            e.live = false;
        }
    }
    if core::ptr::read_volatile(addr_of!(MB_LEN)) == 0 {
        return;
    }
    if MB_LOCK.compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed).is_err() {
        return;
    }
    let now = clock_ffi::raw_mono_us();
    for p in &(*addr_of!(MB))[..MB_LEN] {
        let name = &p.name[..p.name_len as usize];
        let Some(e) = dyn_[..DYN_LEN].iter_mut().find(|e| &e.name[..e.name_len as usize] == name) else {
            continue;
        };
        if p.origin != 0 && e.live && e.origin == 0 && now - e.at_us < LOCAL_HOLD_US {
            continue;
        }
        let w = (p.width as usize).min(VALS_MAX);
        e.vals[..w].copy_from_slice(&p.vals[..w]);
        e.width = e.width.max(p.width);
        e.live = true;
        e.at_us = p.at_us;
        e.origin = p.origin;
    }
    MB_LEN = 0;
    MB_LOCK.store(false, Ordering::Release);
}

/// z-up sensor-core frame -> +Y-up map frame (scaled): (x, y, z) -> (x, z, -y).
fn to_map(v: [f32; 3], k: f32) -> [f32; 3] {
    [v[0] * k, v[2] * k, -v[1] * k]
}

/// The same change of basis on both sides of a rotation: c q c^-1, c = -90°
/// about x. Expanded: (w, x, y, z) -> (w, x, z, -y).
fn quat_to_map(q: [f32; 4]) -> [f32; 4] {
    [q[0], q[1], q[3], -q[2]]
}

/// C ABI over [`publish`] for native producers on the C++ side (the P4 player's wired
/// tracker publishes `tracker_pos` / `tracker_quat` / `tracker_ok` here). Returns
/// whether the value was taken.
///
/// # Safety
/// Loop task, under the player mutex; `name` and `vals` point at `name_len` bytes and
/// `n` floats.
#[no_mangle]
pub unsafe extern "C" fn lm_pool_publish(name: *const u8, name_len: usize, vals: *const f32, n: usize) -> bool {
    if name.is_null() || vals.is_null() {
        return false;
    }
    publish(core::slice::from_raw_parts(name, name_len), core::slice::from_raw_parts(vals, n))
}

// -- set_topic (docs/design/mesh-messaging.md §5; the agent's publish_topic) -------------

/// The origin a value set by a control carries (set_topic from the app or the agent, here or
/// relayed by the mesh): never a mesh node id (those stop at 0xfffe).
pub const ORIGIN_CONTROL: u16 = 0xffff;
/// Longest publication prefix (`rock/`): a prefixed IMU name still fits a topic name.
pub const PREFIX_MAX: usize = 11;

/// This member's publication settings from set_topic{publish}: written by the message
/// handler and read by the mesh tick (mesh_topic.rs), both on the loop task; the tick applies
/// them when the generation moves. Console `MESH TOPIC hz|scope` still sets the mesh's own copy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PubSettings {
    pub gen: u32,
    pub hz: u32,
    pub mesh_scope: bool,
    pub prefix: [u8; PREFIX_MAX],
    pub prefix_len: u8,
}
static mut PUB: PubSettings = PubSettings { gen: 0, hz: 0, mesh_scope: false, prefix: [0; PREFIX_MAX], prefix_len: 0 };

/// The publication settings set_topic last gave (gen 0: never).
pub(crate) fn pub_settings() -> PubSettings {
    // SAFETY: written and read on the loop task only.
    unsafe { *addr_of!(PUB) }
}

/// C ABI over [`pub_settings`] for the mesh tick (mesh_topic.rs): the rate, scope and prefix
/// (`prefix` holds [`PREFIX_MAX`] bytes) set_topic last gave; returns the generation (0: none).
///
/// # Safety
/// Loop task; four writable out-params.
#[no_mangle]
pub unsafe extern "C" fn lm_topic_pub(hz: *mut u32, mesh_scope: *mut bool, prefix: *mut u8, prefix_len: *mut u8) -> u32 {
    let p = pub_settings();
    if hz.is_null() || mesh_scope.is_null() || prefix.is_null() || prefix_len.is_null() {
        return 0;
    }
    *hz = p.hz;
    *mesh_scope = p.mesh_scope;
    core::ptr::copy_nonoverlapping(p.prefix.as_ptr(), prefix, PREFIX_MAX);
    *prefix_len = p.prefix_len;
    p.gen
}

/// A topic name: `[a-z0-9_/]`, 1..=23 bytes (splanc_mesh::topic::valid_name).
fn topic_name_ok(n: &[u8]) -> bool {
    (1..=23).contains(&n.len()) && n.iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'/')
}

fn pb_varint(b: &[u8], o: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for sh in (0..64).step_by(7) {
        let x = *b.get(*o)?;
        *o += 1;
        v |= u64::from(x & 0x7f) << sh;
        if x & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

/// Walk a message body: `f(field, wire, varint, bytes)` per field. None: malformed.
fn pb_fields<'a>(b: &'a [u8], mut f: impl FnMut(u32, u8, u64, &'a [u8])) -> Option<()> {
    let mut o = 0;
    while o < b.len() {
        let key = pb_varint(b, &mut o)?;
        let (field, wire) = ((key >> 3) as u32, (key & 7) as u8);
        match wire {
            0 => f(field, 0, pb_varint(b, &mut o)?, &[]),
            1 => o = o.checked_add(8).filter(|&e| e <= b.len())?,
            2 => {
                let n = pb_varint(b, &mut o)? as usize;
                let e = o.checked_add(n).filter(|&e| e <= b.len())?;
                f(field, 2, 0, &b[o..e]);
                o = e;
            }
            5 => {
                let e = o.checked_add(4).filter(|&e| e <= b.len())?;
                f(field, 5, 0, &b[o..e]);
                o = e;
            }
            _ => return None,
        }
    }
    Some(())
}

/// What a set_topic body asks (parsed in place: the firmware profile drops its values).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SetTopic<'a> {
    pub name: &'a [u8],
    pub vals: [f32; VALS_MAX],
    pub n: usize,
    /// Publication settings (set = true): hz, mesh scope, prefix.
    pub publish: Option<(u32, bool, &'a [u8])>,
}

/// Parse a SetTopic message body. None: malformed, a bad name or prefix, more than 16 values
/// or a value that isn't finite.
pub fn parse_set_topic(body: &[u8]) -> Option<SetTopic<'_>> {
    let mut t = SetTopic { name: &[], vals: [0.0; VALS_MAX], n: 0, publish: None };
    let mut bad = false;
    let mut pubmsg: Option<&[u8]> = None;
    pb_fields(body, |f, w, _, b| match (f, w) {
        (1, 2) => t.name = b,
        // Packed (proto3's default) or one float per field.
        (2, 2) | (2, 5) => {
            for c in b.chunks(4) {
                if c.len() != 4 || t.n >= VALS_MAX {
                    bad = true;
                    return;
                }
                t.vals[t.n] = f32::from_le_bytes([c[0], c[1], c[2], c[3]]);
                t.n += 1;
            }
        }
        (3, 2) => pubmsg = Some(b),
        _ => {}
    })?;
    if bad || t.vals[..t.n].iter().any(|v| !v.is_finite()) {
        return None;
    }
    if !t.name.is_empty() && !topic_name_ok(t.name) {
        return None;
    }
    if t.n > 0 && t.name.is_empty() {
        return None;
    }
    if let Some(pm) = pubmsg {
        let (mut set, mut hz, mut mesh, mut prefix) = (false, 0u32, false, &[][..]);
        pb_fields(pm, |f, w, v, b| match (f, w) {
            (1, 0) => set = v != 0,
            (2, 0) => hz = v.min(u64::from(u32::MAX)) as u32,
            (3, 0) => mesh = v != 0,
            (4, 2) => prefix = b,
            _ => {}
        })?;
        if prefix.len() > PREFIX_MAX || (!prefix.is_empty() && !topic_name_ok(prefix)) {
            return None;
        }
        if set {
            t.publish = Some((hz, mesh, prefix));
        }
    }
    Some(t)
}

/// set_topic (a ClientMessage body): the value goes into this fixture's subscription entry
/// for the topic, as a value heard from the mesh would (origin [`ORIGIN_CONTROL`]), and is
/// never published on from here; `publish` replaces the publication settings. A topic no
/// loaded effect subscribes to has no entry: the value is dropped, as a mesh value would be.
/// Returns whether the message was well formed.
///
/// # Safety
/// Loop task, under the player mutex (the render task drains topics under it too).
pub(crate) unsafe fn set_topic(body: &[u8]) -> bool {
    let Some(t) = parse_set_topic(body) else { return false };
    let now_us = clock_ffi::raw_mono_us();
    if t.n > 0 {
        let dyn_ = &mut *addr_of_mut!(DYN);
        if let Some(e) = dyn_[..DYN_LEN].iter_mut().find(|e| e.name_len != 0 && &e.name[..e.name_len as usize] == t.name) {
            e.vals[..t.n].copy_from_slice(&t.vals[..t.n]);
            e.width = e.width.max(t.n as u8);
            e.live = true;
            e.at_us = now_us;
            e.origin = ORIGIN_CONTROL;
        }
    }
    if let Some((hz, mesh, prefix)) = t.publish {
        let p = &mut *addr_of_mut!(PUB);
        p.gen = p.gen.wrapping_add(1).max(1);
        p.hz = hz.min(50);
        p.mesh_scope = mesh;
        p.prefix = [0; PREFIX_MAX];
        p.prefix[..prefix.len()].copy_from_slice(prefix);
        p.prefix_len = prefix.len() as u8;
    }
    true
}

/// One topic an effect on this fixture subscribes to (the member records' "subscribed" rows).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sub {
    pub name: [u8; NAME_MAX],
    pub name_len: u8,
    pub width: u8,
    /// Who set the value last: 0 this fixture, a mesh node, or [`ORIGIN_CONTROL`].
    pub origin: u16,
    /// Microseconds since the value was produced (None: no value yet).
    pub age_us: Option<i64>,
    /// Bit d: deck d binds it.
    pub decks: u8,
}

/// The `k`th topic subscription on this fixture (a dynamic entry some deck binds by topic),
/// or None past the last. A deck that reads this fixture's own running IMU by topic (`imu/*`)
/// binds the sensor's entry and is not listed.
///
/// # Safety
/// Loop task (the entries change only there, under the player mutex).
pub(crate) unsafe fn subscription(k: usize) -> Option<Sub> {
    let now_us = clock_ffi::raw_mono_us();
    let mut seen = 0usize;
    for i in FIXED..entries() {
        let e = &(*addr_of!(DYN))[i - FIXED];
        if !e.sub || e.name_len == 0 {
            continue;
        }
        let mut decks = 0u8;
        for d in 0..N_DECKS {
            if (*addr_of!(BINDS))[d][..(*addr_of!(BIND_N))[d] as usize].iter().any(|b| b.entry as usize == i) {
                decks |= 1 << d;
            }
        }
        if decks == 0 {
            continue;
        }
        if seen == k {
            return Some(Sub {
                name: e.name,
                name_len: e.name_len,
                width: e.width,
                origin: e.origin,
                age_us: e.live.then(|| now_us.saturating_sub(e.at_us).max(0)),
                decks,
            });
        }
        seen += 1;
    }
    None
}
