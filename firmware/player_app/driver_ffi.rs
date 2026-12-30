//! The driver VM host (FUG-107, docs/design/sensor-core.md §8; supersedes PR
//! #96's design): runs ONE `.fxb` sensor driver — a program with `void poll()`
//! and `export` declarations — on its own task, on the same I2C bus seam as
//! the native sensor core, and publishes its exports into the uniform pool BY
//! NAME. A driver that exports `imu_raw_accel` + `imu_raw_gyro` (counts) can
//! instead feed the native fusion (`feed_imu`), so the MPU-6050 runs either
//! natively or as bytecode with everything downstream identical — the A/B.
//!
//! Memory: nothing is resident until a driver is submitted. The slot (bytes +
//! VM + export table) is heap memory the C++ host hands over (`LmDrvHost`),
//! and is returned on remove_driver — the driver VM costs RAM only while used.
//!
//! Threading (the driver runs on its own task, sensor_bus.cpp `drv_task`):
//! - [`lm_drv_poll`] runs on the driver task holding the host's driver lock
//!   (`LmDrvHost::lock`), never the player mutex: a render frame can't starve it
//!   (on the loop task's try-lock it managed 33 of 100 Hz under a heavy effect,
//!   docs/design/lp-core.md §4.3). It runs the VM and the bus I/O, STAGES the
//!   exports in the slot (a seqlock, one writer) and, for `feed_imu`, queues
//!   the raw sample with its poll time (an SPSC ring of [`IMU_RING`]).
//! - [`lm_drv_publish`] copies the staged exports into the uniform pool; it is
//!   called under the player mutex (render at each frame start, and the loop),
//!   never blocks and never takes the driver lock.
//! - [`lm_drv_ingest`] feeds the queued IMU samples to the native fusion on the
//!   loop task (player mutex held, so in render's idle time): the driver task
//!   preempts render at its poll times, so it carries only the bus I/O, not
//!   the ~30–45 k-cycle `Hub::ingest` per sample (the native path's split too:
//!   sample on time, fuse when the core is free).
//! - submit/remove/state (loop task, player mutex held) take the driver lock
//!   around the slot (order: player mutex -> driver lock; the driver task never
//!   takes the player mutex, so there is no cycle).

use core::ffi::c_void;
use core::ptr::{addr_of, addr_of_mut};
use core::sync::atomic::{AtomicU32, Ordering};

use ledmapper_fx_vm::{Budget, Frame as FxFrame, Outcome, Program, Vm as FxVm, FLAG_DRIVER};
use ledmapper_osc as osc;

use super::{client_arm, fx_error, pb, sensor_ffi, uniform_pool, write_arm, CArm};

/// Largest driver `.fxb` (the MPU-6050 FIFO driver: ~1.1 KB; the UPDI flasher: ~2.5 KB). Heap
/// only while a driver is loaded, like the rest of the slot.
pub const DRV_MAX_BYTES: usize = 4096;
/// Exports a driver may publish.
pub const DRV_MAX_EXPORTS: usize = 8;
/// Opcode budget per poll (a driver is a few dozen bus ops + arithmetic).
pub const DRV_BUDGET: u32 = 20_000;
const MIN_INTERVAL_MS: u32 = 5;
const DEFAULT_INTERVAL_MS: u32 = 10;

/// What the C++ side provides. `alloc`/`free`: heap for the driver slot
/// (MALLOC_CAP_8BIT internal); `bus_ensure`: bring the I2C bus up (installing
/// the sensor core's LmI2cOps) if no native sensor did, true when usable;
/// `scan`: probe 0x08..0x77, writing ACKing addresses to `out`, returning the
/// count; `cycles`: the CPU cycle counter (cost accounting).
#[repr(C)]
pub struct LmDrvHost {
    pub alloc: Option<unsafe extern "C" fn(size: usize) -> *mut c_void>,
    pub free: Option<unsafe extern "C" fn(p: *mut c_void)>,
    pub bus_ensure: Option<unsafe extern "C" fn() -> bool>,
    pub scan: Option<unsafe extern "C" fn(out: *mut u8, cap: usize) -> usize>,
    pub cycles: Option<unsafe extern "C" fn() -> u32>,
    /// GPIO intrinsics (docs/design/lamp-power.md): `gpio_read(pin)` -> 0/1, or
    /// -1 when the pin is refused/unavailable; `gpio_mode(pin, mode)` (0 input,
    /// 1 input + pull-up, 2 input + pull-down) -> applied. The host refuses pins
    /// with another duty (LED outputs, the I2C bus, USB, flash).
    pub gpio_read: Option<unsafe extern "C" fn(pin: u8) -> i32>,
    pub gpio_mode: Option<unsafe extern "C" fn(pin: u8, mode: u8) -> bool>,
    /// The driver lock (a FreeRTOS mutex): `lock(true)` takes, `lock(false)`
    /// gives. The driver task holds it across [`lm_drv_poll`]. None = no-op
    /// (host tests: one thread).
    pub lock: Option<unsafe extern "C" fn(take: bool)>,
    /// A driver was loaded (called with the driver lock held): start the
    /// driver task if it isn't running. It exits by itself once
    /// [`lm_drv_poll`] reports no driver. false: no memory for the task, so nothing would
    /// poll the driver: it is given back and the submit refused.
    pub started: Option<unsafe extern "C" fn() -> bool>,
    /// The driver UART (uart_* intrinsics, UART_DEV's registers): `uart_write(reg,
    /// val)` -> the register write's result (1 = done; for reg 1, the echo matched);
    /// `uart_read(reg)` -> a byte / count, or -1 (timeout, closed). None: no UART.
    pub uart_write: Option<unsafe extern "C" fn(reg: u8, val: u8) -> bool>,
    pub uart_read: Option<unsafe extern "C" fn(reg: u8) -> i32>,
    /// `i2c_present(addr)`: true when a device ACKs the 7-bit address (an address-only
    /// probe on the sensor bus). None: always 0.
    pub probe: Option<unsafe extern "C" fn(addr: u8) -> bool>,
}

static mut HOST: LmDrvHost = LmDrvHost {
    alloc: None,
    free: None,
    bus_ensure: None,
    scan: None,
    cycles: None,
    gpio_read: None,
    gpio_mode: None,
    lock: None,
    started: None,
    uart_write: None,
    uart_read: None,
    probe: None,
};

/// [`lm_drv_poll`]'s answer when no driver is loaded (the driver task exits).
pub const DRV_NONE: u32 = u32::MAX;

/// Holds the host's driver lock for its lifetime.
struct DrvLock;

impl DrvLock {
    unsafe fn take() -> DrvLock {
        if let Some(f) = (*addr_of!(HOST)).lock {
            f(true);
        }
        DrvLock
    }
}

impl Drop for DrvLock {
    fn drop(&mut self) {
        // SAFETY: HOST is set once at boot, before any driver exists.
        if let Some(f) = unsafe { (*addr_of!(HOST)).lock } {
            unsafe { f(false) };
        }
    }
}

/// The pseudo I2C address the compiler aims the GPIO intrinsics at
/// (fx_compiler GPIO_DEV): no 7-bit address reaches it.
pub const GPIO_DEV: u8 = 0x80;
/// The pseudo address of the driver UART (fx_compiler UART_DEV).
pub const UART_DEV: u8 = 0x81;
/// The pseudo address of the driver blob (fx_compiler BLOB_DEV).
pub const BLOB_DEV: u8 = 0x82;
/// The pseudo address of `i2c_present(addr)` (fx_compiler PRESENT_DEV).
pub const PRESENT_DEV: u8 = 0x83;

/// Largest driver blob (a 16 KB tinyAVR image; blob_seek addresses 256 x 64 B).
pub const BLOB_MAX: usize = 16 * 1024;
/// Largest DriverBlob chunk.
pub const BLOB_CHUNK_MAX: usize = 4096;

/// The driver blob: heap from the host, independent of the driver slot (it is
/// uploaded before or after the driver that reads it).
struct Blob {
    ptr: *mut u8,
    total: usize,
    received: usize,
    cursor: usize,
}

static mut BLOB: Blob = Blob { ptr: core::ptr::null_mut(), total: 0, received: 0, cursor: 0 };

unsafe fn blob_free() {
    let b = &mut *addr_of_mut!(BLOB);
    if !b.ptr.is_null() {
        if let Some(f) = (*addr_of!(HOST)).free {
            f(b.ptr as *mut c_void);
        }
    }
    *b = Blob { ptr: core::ptr::null_mut(), total: 0, received: 0, cursor: 0 };
}

/// The uploaded part of the blob (what blob_* reads see).
unsafe fn blob_bytes() -> &'static [u8] {
    let b = &*addr_of!(BLOB);
    if b.ptr.is_null() {
        return &[];
    }
    core::slice::from_raw_parts(b.ptr, b.received)
}

#[derive(Clone, Copy)]
struct ExportRef {
    name: [u8; osc::MAX_NAME],
    name_len: u8,
    slot: u16,
    width: u8,
}

struct Driver {
    /// The program, in its own heap block of exactly `len` bytes (a TTP223 touch driver
    /// is ~350 B: a fixed DRV_MAX_BYTES buffer cost a touch lamp 3.7 KB of heap).
    bytes: *mut u8,
    len: usize,
    vm: FxVm,
    exports: [ExportRef; DRV_MAX_EXPORTS],
    n_exports: usize,
    interval_ms: u32,
    feed_imu: bool,
    next_us: u64,
    /// The previous poll's time (dt), 0 before the first.
    last_us: u64,
    // stats
    polls: u32,
    bus_errors: u32,
    last_outcome: u8, // 0 ok, 1 budget, 2 timeout, 3 bus_error
    cyc_sum: u64,
    cyc_n: u32,
    cyc_mean: u32,
    cyc_max: u32,
    instr_sum: u64,
    instr_mean: u32,
    bus_ops_last: u32,
    jitter_us_max: u32,
    // Staged exports (written by the driver task, published under the player
    // mutex): a seqlock — odd while a poll writes, bumped to even after.
    stage: [[f32; 4]; DRV_MAX_EXPORTS],
    stage_seq: AtomicU32,
    /// The stage_seq last published (player mutex holders only).
    published_seq: u32,
    // feed_imu samples queued for the fusion (driver task -> loop task).
    imu_ring: [ImuSample; IMU_RING],
    imu_head: AtomicU32,
    imu_tail: AtomicU32,
}

/// `feed_imu` samples the driver task may queue ahead of the fusion: 160 ms at
/// 100 Hz (render frames are ~20–30 ms). A full ring drops the NEWEST sample;
/// the fusion's dt comes from each sample's own poll time, so a drop costs a
/// sample, never accuracy.
pub const IMU_RING: usize = 16;

#[derive(Clone, Copy)]
struct ImuSample {
    accel: [i16; 3],
    gyro: [i16; 3],
    t_us: u64,
}

static mut DRV: *mut Driver = core::ptr::null_mut();
/// The loaded driver's name (SubmitDriver.name, a library id; may be empty) and the FNV-1a of
/// its program: the member records' driver row (member_record.rs).
static mut DRV_NAME: [u8; 32] = [0; 32];
static mut DRV_NAME_LEN: u8 = 0;
static mut DRV_HASH: u32 = 0;

/// The loaded driver for the member records: (name length, program hash) with its name in
/// `name`; None with no driver.
///
/// # Safety
/// Loop task.
pub(crate) unsafe fn program(name: &mut [u8; 32]) -> Option<(u8, u32)> {
    if DRV.is_null() {
        return None;
    }
    *name = *addr_of!(DRV_NAME);
    Some((DRV_NAME_LEN, DRV_HASH))
}

/// FNV-1a over `b` (a program's identity in the member records).
pub(crate) fn fnv1a(b: &[u8]) -> u32 {
    b.iter().fold(0x811c_9dc5u32, |h, &x| (h ^ u32::from(x)).wrapping_mul(0x0100_0193))
}

/// Install the host callbacks (once, at boot).
///
/// # Safety
/// `h` valid for the call.
#[no_mangle]
pub unsafe extern "C" fn lm_drv_set_host(h: *const LmDrvHost) {
    if !h.is_null() {
        *addr_of_mut!(HOST) = core::ptr::read(h);
    }
}

/// Bytes a driver slot takes on the heap (reported in driver_state): the slot and
/// its program.
pub fn slot_bytes(program_len: usize) -> usize {
    core::mem::size_of::<Driver>() + program_len
}

/// The pseudo devices above [`GPIO_DEV`]: `i2c_prefetch(addr, reg, n)` writes
/// `[reg, n]` to `PREFETCH_DEV + addr` (fx_compiler I2C_PREFETCH_DEV).
pub const PREFETCH_DEV: u8 = 0x80;
/// The most bytes one prefetch reads (the C6 I2C FIFO).
pub const PREFETCH_MAX: usize = 32;

/// The VM-facing bus: the sensor core's LmI2cOps, counting transactions and
/// failures (and the cycles spent in them, for [`lm_drv_prof_take`]).
///
/// `i2c_prefetch` (D-864): one transaction reads a register window, and the
/// poll's reads inside it are answered from `win` without touching the bus, so
/// an MPU-6050 sample is 1 transaction instead of 6. Each poll gets a fresh bus,
/// so a window never outlives its poll; a write to the device drops it.
struct DrvBus {
    ops: u32,
    errors: u32,
    cyc: u32,
    win_dev: u8, // 0 = no window (0 is never a device: the general call address)
    win_reg: u8,
    win_len: u8,
    win: [u8; PREFETCH_MAX],
}

impl DrvBus {
    fn new() -> Self {
        DrvBus { ops: 0, errors: 0, cyc: 0, win_dev: 0, win_reg: 0, win_len: 0, win: [0; PREFETCH_MAX] }
    }

    /// Bring the I2C bus up for a real device's transaction (sensor_bus.cpp
    /// drv_bus_ensure: a pointer test once the bus is up; the bus can be freed and
    /// made again, so nothing is cached here).
    fn bus_up() -> bool {
        // SAFETY: HOST is set once at boot, before any driver exists.
        unsafe { (*addr_of!(HOST)).bus_ensure.is_some_and(|f| f()) }
    }

    /// One `write_read` transaction, counted and timed.
    fn xfer(&mut self, addr: u8, reg: u8, out: &mut [u8]) -> bool {
        self.ops += 1;
        let c0 = now_cyc();
        let ok = Self::bus_up() && unsafe { sensor_ffi::bus_write_read(addr, &[reg], out) };
        self.cyc = self.cyc.wrapping_add(now_cyc().wrapping_sub(c0));
        self.errors += !ok as u32;
        ok
    }

    /// `i2c_prefetch(dev, reg, n)`: read the window in one transaction.
    fn prefetch(&mut self, dev: u8, bytes: &[u8]) -> bool {
        self.win_dev = 0;
        let &[reg, n] = bytes else { return false };
        if n == 0 || n as usize > PREFETCH_MAX {
            return false;
        }
        let mut win = [0u8; PREFETCH_MAX];
        if !self.xfer(dev, reg, &mut win[..n as usize]) {
            return false;
        }
        self.win = win;
        (self.win_dev, self.win_reg, self.win_len) = (dev, reg, n);
        true
    }

    /// A read inside the prefetched window, answered from it.
    fn from_window(&self, dev: u8, reg: u8, out: &mut [u8]) -> bool {
        let off = reg.wrapping_sub(self.win_reg) as usize;
        if self.win_dev != dev || dev == 0 || reg < self.win_reg || off + out.len() > self.win_len as usize {
            return false;
        }
        out.copy_from_slice(&self.win[off..off + out.len()]);
        true
    }
}

/// The current cycle count (0 without the host callback).
fn now_cyc() -> u32 {
    // SAFETY: HOST is set once at boot, before any driver exists.
    unsafe { (*addr_of!(HOST)).cycles }.map(|f| unsafe { f() }).unwrap_or(0)
}

/// Where the driver task's poll cycles go, summed since the last
/// [`lm_drv_prof_take`]: `[lm_drv_poll, run_poll, bus calls, staging, polls]`.
/// Bus calls include the wire wait. Read by the LM_SENSOR_SIM bench only.
static mut DRV_PROF: [u32; 5] = [0; 5];

/// Copy out and reset the poll-cycle breakdown (5 words, see `DRV_PROF`).
///
/// # Safety
/// `out` valid for 5 words; under the driver lock.
#[no_mangle]
pub unsafe extern "C" fn lm_drv_prof_take(out: *mut u32) {
    let p = &mut *addr_of_mut!(DRV_PROF);
    core::ptr::copy_nonoverlapping(p.as_ptr(), out, p.len());
    *p = [0; 5];
}

impl ledmapper_fx_vm::I2cBus for DrvBus {
    fn write(&mut self, addr: u8, bytes: &[u8]) -> bool {
        // 0x80 + a real 7-bit address (0x08 and up): 0x80..0x87 stay the pseudo devices
        // (GPIO_DEV, UART_DEV, BLOB_DEV, PRESENT_DEV), below any device address.
        if addr >= PREFETCH_DEV + 0x08 {
            return self.prefetch(addr - PREFETCH_DEV, bytes);
        }
        if addr == self.win_dev {
            self.win_dev = 0; // the write may change what the window holds
        }
        self.ops += 1;
        // The pseudo devices: a refusal or timeout is the driver's answer (0 / -1),
        // never a bus error, like GPIO_DEV.
        if addr == UART_DEV {
            return match unsafe { (*addr_of!(HOST)).uart_write } {
                Some(f) if bytes.len() == 2 => unsafe { f(bytes[0], bytes[1]) },
                _ => false,
            };
        }
        if addr == BLOB_DEV {
            // blob_seek(page): reg 1, val = 64-byte page.
            if bytes.len() != 2 || bytes[0] != 1 {
                return false;
            }
            let b = unsafe { &mut *addr_of_mut!(BLOB) };
            let at = bytes[1] as usize * 64;
            if at > b.received {
                return false;
            }
            b.cursor = at;
            return true;
        }
        if addr == GPIO_DEV {
            // gpio_mode(pin, mode): [reg = pin, val = mode]. A refusal is the
            // driver's answer (0), never a bus error.
            return match unsafe { (*addr_of!(HOST)).gpio_mode } {
                Some(f) if bytes.len() == 2 => unsafe { f(bytes[0], bytes[1]) },
                _ => false,
            };
        }
        let c0 = now_cyc();
        let ok = Self::bus_up() && unsafe { sensor_ffi::bus_write(addr, bytes) };
        self.cyc = self.cyc.wrapping_add(now_cyc().wrapping_sub(c0));
        self.errors += !ok as u32;
        ok
    }
    fn read_reg(&mut self, addr: u8, reg: u8, out: &mut [u8]) -> bool {
        if self.from_window(addr, reg, out) {
            return true;
        }
        if addr == UART_DEV {
            self.ops += 1;
            let v = match unsafe { (*addr_of!(HOST)).uart_read } {
                Some(f) => unsafe { f(reg) },
                None => -1,
            };
            return put_be(v, out);
        }
        if addr == PRESENT_DEV {
            self.ops += 1;
            // i2c_present(addr): an address probe; absent is an answer (0), not a bus error.
            let host = unsafe { &*addr_of!(HOST) };
            let up = match (host.bus_ensure, host.probe) {
                (Some(ensure), Some(probe)) if reg < 0x80 => unsafe { ensure() && probe(reg) },
                _ => false,
            };
            return put_be(up as i32, out);
        }
        if addr == BLOB_DEV {
            self.ops += 1;
            let b = unsafe { &mut *addr_of_mut!(BLOB) };
            let v = match reg {
                0 => b.total as i32,
                1 => match unsafe { blob_bytes() }.get(b.cursor) {
                    Some(&x) => {
                        b.cursor += 1;
                        x as i32
                    }
                    None => -1,
                },
                2 => b.cursor as i32,
                _ => -1,
            };
            return put_be(v, out);
        }
        if addr == GPIO_DEV {
            self.ops += 1;
            // gpio_read(pin): one byte, 0 / 1; unavailable -> the VM's -1.
            let v = match unsafe { (*addr_of!(HOST)).gpio_read } {
                Some(f) => unsafe { f(reg) },
                None => -1,
            };
            if v < 0 || out.is_empty() {
                return false;
            }
            out[0] = (v != 0) as u8;
            for o in &mut out[1..] {
                *o = 0;
            }
            return true;
        }
        self.xfer(addr, reg, out)
    }
}

/// A pseudo device's value as the VM reads it: big-endian into `out` (1 or 2
/// bytes); a negative value is a failed read (the VM's -1).
fn put_be(v: i32, out: &mut [u8]) -> bool {
    if v < 0 || out.is_empty() {
        return false;
    }
    let n = out.len();
    for (i, o) in out.iter_mut().enumerate() {
        *o = (v >> (8 * (n - 1 - i))) as u8;
    }
    true
}

unsafe fn free_driver() {
    if !DRV.is_null() {
        let prog = (*DRV).bytes;
        core::ptr::drop_in_place(DRV);
        if let Some(f) = (*addr_of!(HOST)).free {
            f(prog as *mut c_void);
            f(DRV as *mut c_void);
        }
        DRV = core::ptr::null_mut();
    }
    uniform_pool::clear_dynamic();
}

/// One driver-task step: run the driver's poll() if due and stage its exports
/// (feed_imu: straight into the native fusion). Returns the microseconds from
/// `now_us` until the next poll is due, or [`DRV_NONE`] when no driver is loaded.
///
/// The schedule is fixed-rate (`next += interval`, re-anchored only after a
/// whole period was missed), so a late wake costs jitter, never rate. (The
/// driver task rests at least as long as a poll took, so a runaway driver gets
/// at most half the core whatever its priority: sensor_bus.cpp drv_task.)
///
/// # Safety
/// Driver task, holding the driver lock (host tests: the only thread).
#[no_mangle]
pub unsafe extern "C" fn lm_drv_poll(now_us: u64) -> u32 {
    if DRV.is_null() {
        return DRV_NONE;
    }
    let d = &mut *DRV;
    let iv = d.interval_ms as u64 * 1000;
    if now_us < d.next_us {
        return us32((d.next_us - now_us).min(iv));
    }
    let p0 = now_cyc();
    // Lateness vs the schedule = the driver task's wake-up jitter.
    let late = now_us - d.next_us;
    let late32 = late.min(u32::MAX as u64) as u32;
    if d.polls > 0 && late32 > d.jitter_us_max {
        d.jitter_us_max = late32;
    }
    d.next_us = if d.next_us == 0 || late >= iv { now_us + iv } else { d.next_us + iv };
    let Ok(prog) = Program::parse(core::slice::from_raw_parts(d.bytes, d.len)) else { return us32(iv) };
    let mut bus = DrvBus::new();
    let budget = Budget { instructions: DRV_BUDGET, deadline: None };
    let c0 = now_cyc();
    // `time` (s) wraps every 1024 s so f32 keeps ~0.1 ms resolution for a
    // driver's debounce timers on any uptime; `dt` is the real gap since the
    // last poll (timers that accumulate dt never see the wrap).
    let dt_us = if d.last_us == 0 { iv } else { now_us - d.last_us };
    d.last_us = now_us;
    let frame = FxFrame {
        time: (now_us % 1_024_000_000) as f32 / 1e6,
        dt: (dt_us.min(10_000_000)) as f32 / 1e6,
        frame: d.polls,
        ..Default::default()
    };
    let (outcome, counters) = d.vm.run_poll(&prog, &frame, &mut bus, &budget);
    let c1 = now_cyc();
    d.polls = d.polls.wrapping_add(1);
    d.bus_ops_last = bus.ops;
    d.bus_errors = d.bus_errors.wrapping_add(bus.errors);
    d.last_outcome = match outcome {
        Outcome::Ok if bus.errors > 0 => 3,
        Outcome::Ok => 0,
        Outcome::Budget => 1,
        _ => 2,
    };
    let c = c1.wrapping_sub(c0);
    d.cyc_sum += c as u64;
    d.cyc_max = d.cyc_max.max(c);
    d.instr_sum += counters.instrs as u64;
    d.cyc_n += 1;
    if d.cyc_n >= 64 {
        d.cyc_mean = (d.cyc_sum / d.cyc_n as u64) as u32;
        d.instr_mean = (d.instr_sum / d.cyc_n as u64) as u32;
        d.cyc_sum = 0;
        d.instr_sum = 0;
        d.cyc_n = 0;
    }
    // A poll with a bus error stages nothing (a -1 read is a valid i16).
    if d.last_outcome == 0 {
        stage_exports(d, now_us);
    }
    let p1 = now_cyc();
    let prof = &mut *addr_of_mut!(DRV_PROF);
    for (w, v) in prof.iter_mut().zip([p1.wrapping_sub(p0), c, bus.cyc, p1.wrapping_sub(c1), 1]) {
        *w = w.wrapping_add(v);
    }
    us32(d.next_us.saturating_sub(now_us).min(iv))
}

/// A wait in us as the u32 the C side takes (never [`DRV_NONE`]).
fn us32(us: u64) -> u32 {
    us.min(DRV_NONE as u64 - 1) as u32
}

/// The `feed_imu` sample an export carries: `(age, is_gyro)`, where age 0 is
/// the poll's newest sample (`imu_raw_accel` / `imu_raw_gyro`) and 1, 2 the
/// older FIFO frames (`imu_raw_*_1`, `imu_raw_*_2`).
fn imu_export(name: &[u8], width: u8) -> Option<(usize, bool)> {
    if width != 3 {
        return None;
    }
    Some(match name {
        b"imu_raw_accel" => (0, false),
        b"imu_raw_gyro" => (0, true),
        b"imu_raw_accel_1" => (1, false),
        b"imu_raw_gyro_1" => (1, true),
        b"imu_raw_accel_2" => (2, false),
        b"imu_raw_gyro_2" => (2, true),
        _ => return None,
    })
}

/// Write the poll's exports into the stage; `feed_imu` samples go to the ring.
///
/// A driver that drains a FIFO (D-869) also exports `imu_fifo` = (samples this
/// poll, sample period s): its n samples are queued oldest first, the newest at
/// the poll time and each older one a period before. Without it, one sample
/// per poll at the poll time.
unsafe fn stage_exports(d: &mut Driver, now_us: u64) {
    let mut acc = [None; 3];
    let mut gyr = [None; 3];
    let mut fifo: Option<(usize, u64)> = None;
    let seq = d.stage_seq.load(Ordering::Relaxed);
    d.stage_seq.store(seq | 1, Ordering::Relaxed);
    core::sync::atomic::fence(Ordering::Release);
    for (i, e) in d.exports[..d.n_exports].iter().enumerate() {
        let mut v = [0.0f32; 4];
        d.vm.export(e.slot as usize, &mut v[..e.width as usize]);
        let name = &e.name[..e.name_len as usize];
        if d.feed_imu {
            if let Some((age, is_gyro)) = imu_export(name, e.width) {
                let xyz = Some([v[0] as i16, v[1] as i16, v[2] as i16]);
                if is_gyro {
                    gyr[age] = xyz;
                } else {
                    acc[age] = xyz;
                }
            } else if e.width == 2 && name == b"imu_fifo" {
                let n = (v[0].max(0.0) as usize).min(3);
                fifo = Some((n, (v[1].clamp(0.0, 1.0) * 1e6) as u64));
            }
        }
        core::ptr::write_volatile(addr_of_mut!(d.stage[i]), v);
    }
    d.stage_seq.store((seq | 1).wrapping_add(1), Ordering::Release);
    let (n, period_us) = fifo.unwrap_or((1, 0));
    for age in (0..n).rev() {
        let (Some(a), Some(g)) = (acc[age], gyr[age]) else { continue };
        let head = d.imu_head.load(Ordering::Relaxed);
        if head.wrapping_sub(d.imu_tail.load(Ordering::Acquire)) >= IMU_RING as u32 {
            break; // full: drop the newest
        }
        let t_us = now_us.saturating_sub(age as u64 * period_us);
        let slot = addr_of_mut!(d.imu_ring[head as usize % IMU_RING]);
        core::ptr::write_volatile(slot, ImuSample { accel: a, gyro: g, t_us });
        d.imu_head.store(head.wrapping_add(1), Ordering::Release);
    }
}

/// Feed the queued `feed_imu` samples to the native fusion, oldest first.
///
/// # Safety
/// Loop task, under the player mutex (the slot can't be freed meanwhile); the
/// only consumer of the ring and, while the driver VM owns the IMU, the only
/// context that touches the hub.
#[no_mangle]
pub unsafe extern "C" fn lm_drv_ingest() {
    let d = DRV;
    if d.is_null() {
        return;
    }
    let head = (*d).imu_head.load(Ordering::Acquire);
    let mut tail = (*d).imu_tail.load(Ordering::Relaxed);
    while tail != head {
        let s = core::ptr::read_volatile(addr_of!((*d).imu_ring[tail as usize % IMU_RING]));
        tail = tail.wrapping_add(1);
        (*d).imu_tail.store(tail, Ordering::Release);
        sensor_ffi::ingest_external(s.accel, s.gyro, s.t_us);
    }
}

/// Publish the latest staged exports into the uniform pool (no-op when nothing
/// new was staged). Never blocks: a poll mid-write is simply picked up by the
/// next call.
///
/// # Safety
/// Under the player mutex (render frame start, the loop task).
#[no_mangle]
pub unsafe extern "C" fn lm_drv_publish() {
    let d = DRV;
    if d.is_null() {
        return;
    }
    // Through the raw pointer (no `&mut Driver`): the driver task may be
    // mid-poll on the same slot. Only the stage (seqlock, volatile) and the
    // fields fixed at load (exports, feed_imu) are read here.
    let s1 = (*d).stage_seq.load(Ordering::Acquire);
    if s1 & 1 != 0 || s1 == (*d).published_seq {
        return;
    }
    let n = (*d).n_exports;
    let mut vals = [[0.0f32; 4]; DRV_MAX_EXPORTS];
    // Volatile copy: the driver task may rewrite the stage under us (the seq
    // check below then discards this copy).
    for (i, v) in vals[..n].iter_mut().enumerate() {
        *v = core::ptr::read_volatile(addr_of!((*d).stage[i]));
    }
    core::sync::atomic::fence(Ordering::Acquire);
    if (*d).stage_seq.load(Ordering::Relaxed) != s1 {
        return;
    }
    (*d).published_seq = s1;
    let feed_imu = (*d).feed_imu;
    for (e, v) in (*addr_of!((*d).exports))[..n].iter().zip(vals.iter()) {
        let name = &e.name[..e.name_len as usize];
        if feed_imu && (imu_export(name, e.width).is_some() || name == b"imu_fifo") {
            continue; // the fusion's input, not a uniform
        }
        uniform_pool::publish(name, &v[..e.width as usize]);
    }
}

/// Load a driver (replacing any running one). An error is its (code, message): the caller
/// builds the one error reply (a ServerMessage per return here cost ~5 KB of loopTask
/// stack once the crate was built for size).
unsafe fn load(fxb: &[u8], interval_ms: u32, feed_imu: bool) -> Result<(), (&'static str, &'static str)> {
    if fxb.len() > DRV_MAX_BYTES {
        return Err(("driver_too_large", "driver fxb exceeds the 4 KiB driver buffer"));
    }
    let prog = Program::parse(fxb).map_err(|_| ("bad_fxb", "driver fxb failed to parse"))?;
    if prog.flags & FLAG_DRIVER == 0 {
        return Err(("not_a_driver", "that program has no poll(); submit it as an effect"));
    }
    let table = osc::parse_manifest(prog.manifest);
    let host = &*addr_of!(HOST);
    let (Some(alloc), Some(_)) = (host.alloc, host.bus_ensure) else {
        return Err(("unsupported", "this firmware has no driver host"));
    };
    // The I2C bus comes up at the driver's first I2C transaction (DrvBus::bus_up), not
    // here: a GPIO-only driver (a touch module) never pays for the I2C controller. No bus
    // (pins disabled or conflicting) is not fatal: an I2C driver's ops then fail, which
    // driver_state reports as bus errors (last_outcome 3).
    //
    // A replacement keeps the running driver's slot (every slot is the same size) and, for
    // a program of the same size (the same driver sent again), its program block: it never
    // needs a second slot, and a refusal (a different program the heap can't hold) leaves
    // the old driver running. Freeing first and allocating again could fail on a tight
    // heap (the program landing in the slot's hole) and leave the lamp without its driver,
    // its touch switch dead until a restart (HITL c6-86ff9c, 560+560 with the mesh on).
    let free = |q: *mut c_void| {
        if let Some(f) = host.free {
            f(q);
        }
    };
    let old = DRV;
    let (p, bytes) = if old.is_null() {
        uniform_pool::clear_dynamic();
        // The slot (the big block) first, so the program can't split the hole it needs.
        let p = alloc(core::mem::size_of::<Driver>()) as *mut Driver;
        if p.is_null() {
            return Err(("no_memory", "not enough heap for the driver VM"));
        }
        let bytes = alloc(fxb.len().max(1)) as *mut u8;
        if bytes.is_null() {
            free(p as *mut c_void);
            return Err(("no_memory", "not enough heap for the driver program"));
        }
        (p, bytes)
    } else {
        let old_bytes = (*old).bytes;
        let bytes = if (*old).len == fxb.len() {
            old_bytes
        } else {
            let b = alloc(fxb.len().max(1)) as *mut u8;
            if b.is_null() {
                return Err(("no_memory", "not enough heap for the driver program"));
            }
            b
        };
        // Nothing past here can fail: the old driver goes, its slot is reused.
        DRV = core::ptr::null_mut();
        core::ptr::drop_in_place(old);
        if bytes != old_bytes {
            free(old_bytes as *mut c_void);
        }
        uniform_pool::clear_dynamic();
        (old, bytes)
    };
    core::ptr::copy_nonoverlapping(fxb.as_ptr(), bytes, fxb.len());
    // Field-by-field init in place: no 6+ KB Driver temporary on this stack.
    FxVm::init_in_place(addr_of_mut!((*p).vm));
    addr_of_mut!((*p).bytes).write(bytes);
    addr_of_mut!((*p).len).write(fxb.len());
    let mut ex = [ExportRef { name: [0; osc::MAX_NAME], name_len: 0, slot: 0, width: 0 }; DRV_MAX_EXPORTS];
    let mut n = 0;
    for port in table.ports() {
        if n >= DRV_MAX_EXPORTS {
            break;
        }
        let b = port.name().as_bytes();
        ex[n].name[..b.len()].copy_from_slice(b);
        ex[n].name_len = b.len() as u8;
        ex[n].slot = port.slot;
        ex[n].width = port.width.clamp(1, 4);
        n += 1;
    }
    addr_of_mut!((*p).exports).write(ex);
    addr_of_mut!((*p).n_exports).write(n);
    let iv = if interval_ms == 0 { DEFAULT_INTERVAL_MS } else { interval_ms.max(MIN_INTERVAL_MS) };
    addr_of_mut!((*p).interval_ms).write(iv);
    addr_of_mut!((*p).feed_imu).write(feed_imu);
    addr_of_mut!((*p).next_us).write(0);
    addr_of_mut!((*p).last_us).write(0);
    addr_of_mut!((*p).cyc_sum).write(0);
    addr_of_mut!((*p).instr_sum).write(0);
    for f in [
        addr_of_mut!((*p).polls),
        addr_of_mut!((*p).bus_errors),
        addr_of_mut!((*p).cyc_n),
        addr_of_mut!((*p).cyc_mean),
        addr_of_mut!((*p).cyc_max),
        addr_of_mut!((*p).instr_mean),
        addr_of_mut!((*p).bus_ops_last),
        addr_of_mut!((*p).jitter_us_max),
    ] {
        f.write(0);
    }
    addr_of_mut!((*p).last_outcome).write(0);
    addr_of_mut!((*p).stage).write([[0.0; 4]; DRV_MAX_EXPORTS]);
    addr_of_mut!((*p).stage_seq).write(AtomicU32::new(0));
    addr_of_mut!((*p).published_seq).write(0);
    addr_of_mut!((*p).imu_ring).write([ImuSample { accel: [0; 3], gyro: [0; 3], t_us: 0 }; IMU_RING]);
    addr_of_mut!((*p).imu_head).write(AtomicU32::new(0));
    addr_of_mut!((*p).imu_tail).write(AtomicU32::new(0));
    DRV = p;
    if feed_imu {
        // The VM driver now owns the IMU: stop the native sampler (if any) and
        // switch the hub to externally fed samples.
        sensor_ffi::start_external();
    }
    Ok(())
}

// -- protocol -------------------------------------------------------------------

/// ServerMessage field numbers.
const ARM_I2C_SCAN_RESULT: u32 = 28;
const ARM_DRIVER_STATE: u32 = 29;

pub(crate) unsafe fn handle_scan_i2c(out: *mut u8, out_cap: usize) -> i32 {
    let host = &*addr_of!(HOST);
    let mut addrs = [0u8; 112];
    let mut n = 0usize;
    if let (Some(ensure), Some(scan)) = (host.bus_ensure, host.scan) {
        if ensure() {
            n = scan(addrs.as_mut_ptr(), addrs.len());
        }
    }
    write_arm(out, out_cap, ARM_I2C_SCAN_RESULT, |w| {
        if n > 0 {
            // repeated uint32 addresses = 1 [packed]
            w.key(1, 2);
            w.varint(n as u64);
            for &a in &addrs[..n] {
                w.byte(a); // all < 0x80: one varint byte each
            }
        }
    })
}

pub(crate) unsafe fn handle_submit_driver(frame: &[u8], out: *mut u8, out_cap: usize) -> i32 {
    let Some(CArm::SubmitDriver(m)) = client_arm(frame) else {
        return super::encode_reply(&fx_error("bad_fxb", "submit_driver is malformed"), out, out_cap);
    };
    {
        let _lock = DrvLock::take();
        if let Err((code, message)) = load(m.fxb(), m.poll_interval_ms(), m.feed_imu()) {
            return super::encode_reply(&fx_error(code, message), out, out_cap);
        }
        if (*addr_of!(HOST)).started.is_some_and(|f| !f()) {
            free_driver();
            return super::encode_reply(&fx_error("no_memory", "not enough heap for the driver task"), out, out_cap);
        }
        let name = m.name().as_bytes();
        let n = name.len().min(32);
        *addr_of_mut!(DRV_NAME) = [0; 32];
        (*addr_of_mut!(DRV_NAME))[..n].copy_from_slice(&name[..n]);
        DRV_NAME_LEN = n as u8;
        DRV_HASH = fnv1a(m.fxb());
    }
    handle_get_driver_state(out, out_cap)
}

/// Load one chunk of the driver blob (DriverBlob): stop-and-wait, in order.
unsafe fn blob_chunk(offset: usize, data: &[u8], total: usize) -> Result<(), pb::ServerMessage> {
    let host = &*addr_of!(HOST);
    let Some(alloc) = host.alloc else {
        return Err(fx_error("unsupported", "this firmware has no driver host"));
    };
    if data.len() > BLOB_CHUNK_MAX {
        return Err(fx_error("blob_too_large", "a driver_blob chunk is at most 4096 bytes"));
    }
    if offset == 0 {
        blob_free();
        if total == 0 {
            return Ok(());
        }
        if total > BLOB_MAX {
            return Err(fx_error("blob_too_large", "the driver blob is at most 16384 bytes"));
        }
        let p = alloc(total) as *mut u8;
        if p.is_null() {
            return Err(fx_error("no_memory", "not enough heap for the driver blob"));
        }
        *addr_of_mut!(BLOB) = Blob { ptr: p, total, received: 0, cursor: 0 };
    }
    let b = &mut *addr_of_mut!(BLOB);
    if b.ptr.is_null() || offset != b.received || b.received + data.len() > b.total {
        return Err(fx_error("blob_offset", "driver_blob chunks must arrive in order from offset 0 and fit `total`"));
    }
    core::ptr::copy_nonoverlapping(data.as_ptr(), b.ptr.add(offset), data.len());
    b.received += data.len();
    Ok(())
}

pub(crate) unsafe fn handle_driver_blob(frame: &[u8], out: *mut u8, out_cap: usize) -> i32 {
    let Some(CArm::DriverBlob(m)) = client_arm(frame) else {
        return super::encode_reply(&fx_error("blob_offset", "driver_blob is malformed"), out, out_cap);
    };
    // Under the driver lock: the driver task's poll reads the blob (blob_next / blob_seek).
    let r = {
        let _lock = DrvLock::take();
        blob_chunk(m.offset() as usize, m.data(), m.total() as usize)
    };
    if let Err(e) = r {
        return super::encode_reply(&e, out, out_cap);
    }
    handle_get_driver_state(out, out_cap)
}

pub(crate) unsafe fn handle_remove_driver(out: *mut u8, out_cap: usize) -> i32 {
    {
        let _lock = DrvLock::take();
        free_driver();
    }
    handle_get_driver_state(out, out_cap)
}

pub(crate) unsafe fn handle_get_driver_state(out: *mut u8, out_cap: usize) -> i32 {
    let _lock = DrvLock::take();
    write_arm(out, out_cap, ARM_DRIVER_STATE, |w| {
        let blob = &*addr_of!(BLOB);
        if blob.total > 0 {
            w.uint(14, blob.total as u64);
            w.uint(15, blob.received as u64);
        }
        if DRV.is_null() {
            return;
        }
        let d = &*DRV;
        w.uint(1, 1); // running
        w.uint(2, d.interval_ms as u64);
        for e in &d.exports[..d.n_exports] {
            let mut v = [0.0f32; 4];
            d.vm.export(e.slot as usize, &mut v[..e.width as usize]);
            w.value_msg(3, super::ValueKey::Name(&e.name[..e.name_len as usize]), &v[..e.width as usize]);
        }
        let oc: &[u8] = match d.last_outcome {
            0 => b"ok",
            1 => b"budget",
            2 => b"timeout",
            _ => b"bus_error",
        };
        if d.polls > 0 {
            w.bytes(4, oc);
        }
        w.uint(5, d.polls as u64);
        w.uint(6, d.bus_errors as u64);
        w.uint(7, d.cyc_mean as u64);
        w.uint(8, d.cyc_max as u64);
        w.uint(9, d.instr_mean as u64);
        w.uint(10, d.bus_ops_last as u64);
        w.uint(11, slot_bytes(d.len) as u64);
        w.uint(12, d.jitter_us_max as u64);
        w.uint(13, d.feed_imu as u64);
    })
}
