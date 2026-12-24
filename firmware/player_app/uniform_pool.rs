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
//! - another mesh member's IMU (mesh_ffi.rs, `splanc_mesh::sensor`): the fixed
//!   `mesh_imu_*` entries, the newest sample a member broadcast (a hand-held
//!   "magic rock" driving the room), plus its age;
//! - dynamic entries published by name (`publish`) — the hook the on-device
//!   driver VM's exports use (FUG-107), so a VM-driven sensor lands in the
//!   same pool.
//!
//! Binding happens off the render path: at effect load (`bind`, loop task) and
//! when a NEW dynamic name appears (`publish` rebinds). The render task's
//! per-frame `apply` is a short loop of slot writes; with nothing bound it is
//! one branch. Everything runs under the player mutex like the rest of ffi.rs.

use core::ptr::{addr_of, addr_of_mut};
use core::sync::atomic::{fence, AtomicU32, Ordering};

use ledmapper_fx_vm::Program;
use ledmapper_osc as osc;
use ledmapper_sensor::math::Quat;

use super::{clock_ffi, deck, fx_set_uniform, sensor_ffi, N_DECKS};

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
pub const SENSOR_ENTRIES: [(&str, u8); 9] = [
    // Fixture->world orientation, (w, x, y, z), map axes (+Y up).
    ("imu_quat", 4),
    // (roll, pitch, yaw) radians, aerospace Z-Y-X about the sensor core's
    // z-up axes (yaw = heading about vertical); yaw drifts without a magnetometer.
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

/// Another member's IMU over the mesh (docs/design/sensor-core.md "Sharing a sensor over
/// the mesh"): (uniform name, first float of the sample, width). The sample's floats are
/// `splanc_mesh::sensor::VALS` (map frame, the local `imu_*` units). Written once a sample
/// has arrived, except `mesh_imu_age` (always).
pub const MESH_ENTRIES: [(&str, u8, u8); 8] = [
    ("mesh_imu_quat", 0, 4),
    ("mesh_imu_gravity", 4, 3),
    ("mesh_imu_lin_accel", 7, 3),
    ("mesh_imu_gyro", 10, 3),
    ("mesh_imu_shake", 13, 1),
    ("mesh_imu_tap", 14, 1),
    ("mesh_imu_shake_count", 15, 1),
    // Seconds since the newest sample was read on its fixture (on this one's clock, via mesh
    // time); MESH_AGE_NONE with none since the mesh came on. Fade out when it grows (> 1 s:
    // the rock is off, out of range or asleep).
    ("mesh_imu_age", 0, 1),
];
/// `mesh_imu_age` with no sample.
pub const MESH_AGE_NONE: f32 = 1.0e6;
/// Floats in a shared sample (`splanc_mesh::sensor::N_VALS`).
pub const MESH_VALS: usize = 16;

const CLOCK0: usize = SENSOR_ENTRIES.len();
const MESH0: usize = CLOCK0 + CLOCK_ENTRIES.len();
/// Fixed entries (sensor + clock + mesh); dynamic ones follow.
const FIXED: usize = MESH0 + MESH_ENTRIES.len();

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
/// Any deck reads a mesh_imu entry (gates the render read).
static mut BINDS_MESH: [bool; N_DECKS] = [false; N_DECKS];

/// The newest shared sample: written by the loop task (the mesh tick), read by render. A
/// seqlock like the sensor snapshot's (the writer never waits for the renderer).
#[derive(Clone, Copy)]
struct Remote {
    vals: [f32; MESH_VALS],
    /// Local µs (esp_timer) the sample was read on its fixture; None: no sample.
    at_us: Option<i64>,
}
static REMOTE_SEQ: AtomicU32 = AtomicU32::new(0);
static mut REMOTE: Remote = Remote { vals: [0.0; MESH_VALS], at_us: None };
static mut REMOTE_LAST: Remote = Remote { vals: [0.0; MESH_VALS], at_us: None };

unsafe fn remote() -> Remote {
    for _ in 0..4 {
        let s1 = REMOTE_SEQ.load(Ordering::Acquire);
        if s1 & 1 == 0 {
            let r = core::ptr::read_volatile(addr_of!(REMOTE));
            fence(Ordering::Acquire);
            if REMOTE_SEQ.load(Ordering::Relaxed) == s1 {
                *addr_of_mut!(REMOTE_LAST) = r;
                return r;
            }
        }
    }
    *addr_of!(REMOTE_LAST)
}

/// Some deck binds a `clock*` uniform (the loop task keeps the clock cache fresh).
pub(crate) fn clock_bound() -> bool {
    // SAFETY: written on the loop task under the mutex, like every reader.
    unsafe { (*addr_of!(BINDS_CLOCK)).iter().any(|&b| b) }
}

fn entry_name(i: usize) -> &'static [u8] {
    if i < CLOCK0 {
        SENSOR_ENTRIES[i].0.as_bytes()
    } else if i < MESH0 {
        CLOCK_ENTRIES[i - CLOCK0].0.as_bytes()
    } else if i < FIXED {
        MESH_ENTRIES[i - MESH0].0.as_bytes()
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
    } else if i < MESH0 {
        CLOCK_ENTRIES[i - CLOCK0].1
    } else if i < FIXED {
        MESH_ENTRIES[i - MESH0].2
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
    let mut mesh = false;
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
            clock |= (CLOCK0..MESH0).contains(&i);
            mesh |= (MESH0..FIXED).contains(&i);
        }
    }
    (*addr_of_mut!(BIND_N))[d] = n as u8;
    (*addr_of_mut!(BINDS_SENSOR))[d] = sensor;
    (*addr_of_mut!(BINDS_CLOCK))[d] = clock;
    (*addr_of_mut!(BINDS_MESH))[d] = mesh;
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
    let need_mesh = (*addr_of!(BINDS_MESH)).iter().any(|&b| b);
    let rem = if need_mesh { Some(remote()) } else { None };
    for d in 0..N_DECKS {
        for b in &(*addr_of!(BINDS))[d][..n[d] as usize] {
            let i = b.entry as usize;
            let mut v = [0.0f32; VALS_MAX];
            if (MESH0..FIXED).contains(&i) {
                let Some(r) = rem.as_ref() else { continue };
                let (_, first, width) = MESH_ENTRIES[i - MESH0];
                if i - MESH0 == MESH_ENTRIES.len() - 1 {
                    v[0] = r.at_us.map_or(MESH_AGE_NONE, |at| {
                        (clock_ffi::raw_mono_us().saturating_sub(at)).max(0) as f32 * 1e-6
                    });
                } else {
                    if r.at_us.is_none() {
                        continue;
                    }
                    let (f, w) = (first as usize, width as usize);
                    v[..w].copy_from_slice(&r.vals[f..f + w]);
                }
            } else if (CLOCK0..MESH0).contains(&i) {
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
                    _ => v[0] = s.shake_count as f32,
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

// -- a shared IMU (mesh_ffi.rs, splanc_mesh::sensor) ---------------------------------

/// This fixture's running IMU as a shared sample's floats (`splanc_mesh::sensor::VALS`, the
/// map frame and units the `imu_*` uniforms use) into `out`. Returns the count written
/// ([`MESH_VALS`]), or 0 with no sensor running (or `cap` too small). Lock-free (the
/// snapshot's seqlock): the mesh tick calls it at its send rate.
///
/// # Safety
/// `out` points at `cap` floats.
#[no_mangle]
pub unsafe extern "C" fn lm_imu_share_sample(out: *mut f32, cap: u32) -> u32 {
    if out.is_null() || (cap as usize) < MESH_VALS {
        return 0;
    }
    let Some(s) = sensor_ffi::running_snapshot() else { return 0 };
    let g = 1.0 / ledmapper_sensor::math::GRAVITY;
    let o = core::slice::from_raw_parts_mut(out, MESH_VALS);
    o[0..4].copy_from_slice(&quat_to_map(s.quat));
    o[4..7].copy_from_slice(&to_map(s.gravity, 1.0));
    o[7..10].copy_from_slice(&to_map(s.linear_accel, g));
    o[10..13].copy_from_slice(&to_map(s.gyro, 1.0));
    o[13] = s.shake;
    o[14] = s.tap_count as f32;
    o[15] = s.shake_count as f32;
    MESH_VALS as u32
}

/// A member's sample (`n` = [`MESH_VALS`] floats, read on its fixture at local `sample_us`),
/// from `origin`; `n` = 0 forgets it (the mesh went off: `mesh_imu_age` reads
/// [`MESH_AGE_NONE`] and the other entries stop being written, so their uniforms hold the
/// last sample, as the local `imu_*` do when a sensor stops).
///
/// # Safety
/// Loop task (the one writer); `vals` points at `n` floats.
#[no_mangle]
pub unsafe extern "C" fn lm_imu_share_rx(origin: u16, vals: *const f32, n: u32, sample_us: i64) {
    // Latest wins across origins (two rocks: the newer sample of either); the mesh logs who.
    let _ = origin;
    let mut r = Remote { vals: [0.0; MESH_VALS], at_us: None };
    if !vals.is_null() && n as usize >= MESH_VALS {
        let v = core::slice::from_raw_parts(vals, MESH_VALS);
        if v.iter().any(|x| !x.is_finite()) {
            return;
        }
        r.vals.copy_from_slice(v);
        r.at_us = Some(sample_us);
    }
    let seq = REMOTE_SEQ.load(Ordering::Relaxed);
    REMOTE_SEQ.store(seq.wrapping_add(1), Ordering::Relaxed);
    fence(Ordering::Release);
    core::ptr::write_volatile(addr_of_mut!(REMOTE), r);
    fence(Ordering::Release);
    REMOTE_SEQ.store(seq.wrapping_add(2), Ordering::Release);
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
