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

use ledmapper_fx_vm::Program;
use ledmapper_osc as osc;
use ledmapper_sensor::math::Quat;

use super::{audio_ffi, beat_ffi, clock_ffi, deck, fx_set_uniform, sensor_ffi, N_DECKS};

/// Pool entries: the fixed sensor names + up to 8 dynamic ones (one driver's
/// exports; each dynamic entry is 92 B of static RAM: up to a mat4).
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
}

const EMPTY: Entry = Entry { name: [0; NAME_MAX], name_len: 0, width: 0, vals: [0.0; VALS_MAX], live: false };

#[derive(Clone, Copy)]
struct Bind {
    entry: u8,
    slot: u16,
    width: u8,
}

const NO_BIND: Bind = Bind { entry: 0, slot: 0, width: 0 };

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
    let table = osc::parse_manifest(manifest);
    let mut n = 0usize;
    let mut sensor = false;
    let mut clock = false;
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
            (*addr_of_mut!(BINDS))[d][n] = Bind { entry: i as u8, slot: port.slot, width: w };
            n += 1;
            sensor |= i < CLOCK0;
            clock |= (CLOCK0..AUDIO0).contains(&i);
            audio |= (AUDIO0..BEAT0).contains(&i);
            beat |= (BEAT0..FIXED).contains(&i);
        }
    }
    (*addr_of_mut!(BIND_N))[d] = n as u8;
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
            if DYN_LEN >= dyn_.len() || (0..FIXED).any(|i| entry_name(i) == name) {
                return false;
            }
            let e = &mut dyn_[DYN_LEN];
            *e = EMPTY;
            e.name[..name.len()].copy_from_slice(name);
            e.name_len = name.len() as u8;
            e.width = vals.len() as u8;
            DYN_LEN += 1;
            rebind_all();
            DYN_LEN - 1
        }
    };
    let e = &mut dyn_[i];
    e.vals[..vals.len()].copy_from_slice(vals);
    e.live = true;
    true
}

/// Drop every dynamic entry (driver removed) and rebind.
///
/// # Safety
/// Loop task, under the player mutex.
pub(crate) unsafe fn clear_dynamic() {
    DYN_LEN = 0;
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
    let need_audio = (*addr_of!(BINDS_AUDIO)).iter().any(|&b| b);
    let hop = if need_audio { audio_ffi::live_hop() } else { None };
    let need_beat = (*addr_of!(BINDS_BEAT)).iter().any(|&b| b);
    let beat = if need_beat { beat_ffi::frame_out() } else { None };
    for d in 0..N_DECKS {
        for b in &(*addr_of!(BINDS))[d][..n[d] as usize] {
            let i = b.entry as usize;
            let mut v = [0.0f32; VALS_MAX];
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
