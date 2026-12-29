//! FUG-107 driver VM through the C ABI, and the native-vs-VM A/B for the
//! MPU-6050 (docs/design/sensor-core.md §8): the same raw sample stream through
//! (A) the native driver path (Hub::ingest at the IMU clock) and (B) the
//! bytecode driver (firmware/sensor/drivers/mpu6050.fx) feeding the same native
//! fusion via submit_driver{feed_imu}. Also: scan_i2c, a plain driver's export
//! landing in an effect uniform through the pool, remove_driver.

#[path = "../../sensor/tests/fake_mpu.rs"]
mod fake_mpu;

use core::ffi::c_void;
use fake_mpu::{FakeBus, FakeMpu};
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_drv_ingest, lm_drv_poll, lm_drv_publish, lm_drv_set_host, lm_fx_load, lm_fx_set_active, lm_fx_shade, lm_fx_update, lm_player_handle,
    lm_player_init, lm_sensor_set_ops, LmDrvHost, LmI2cOps, FEATURES,
};
use ledmapper_sensor::mpu6050::{Config, Raw};
use ledmapper_sensor::{BusError, Hub, I2cBus};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;
use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Mutex;

static BUS: Mutex<Option<usize>> = Mutex::new(None);

fn bus() -> &'static mut FakeBus {
    let p = BUS.lock().unwrap().expect("bus");
    unsafe { &mut *(p as *mut FakeBus) }
}

unsafe extern "C" fn wr(_: *mut c_void, addr: u8, w: *const u8, wn: usize, r: *mut u8, rn: usize) -> i32 {
    match bus().write_read(addr, core::slice::from_raw_parts(w, wn), core::slice::from_raw_parts_mut(r, rn)) {
        Ok(()) => 0,
        Err(BusError::Nack) => 1,
        Err(_) => 2,
    }
}
unsafe extern "C" fn w(_: *mut c_void, addr: u8, b: *const u8, n: usize) -> i32 {
    match bus().write(addr, core::slice::from_raw_parts(b, n)) {
        Ok(()) => 0,
        Err(BusError::Nack) => 1,
        Err(_) => 2,
    }
}
struct SyncOps(LmI2cOps);
// SAFETY: ctx is null; the callbacks are plain fns.
unsafe impl Sync for SyncOps {}
static OPS: SyncOps = SyncOps(LmI2cOps { ctx: core::ptr::null_mut(), write_read: Some(wr), write: Some(w), cycles: None });

const ALIGN: usize = 16;
/// Heap bytes the driver host holds now, and bus_ensure calls (the I2C bus brought up).
static LIVE: AtomicI32 = AtomicI32::new(0);
static ENSURES: AtomicI32 = AtomicI32::new(0);
/// Refuse allocations of at least this many bytes (a tight heap); 0 = never.
static REFUSE_FROM: AtomicI32 = AtomicI32::new(0);
unsafe extern "C" fn h_alloc(n: usize) -> *mut c_void {
    let r = REFUSE_FROM.load(Ordering::SeqCst);
    if r > 0 && n >= r as usize {
        return core::ptr::null_mut();
    }
    LIVE.fetch_add(n as i32, Ordering::SeqCst);
    // Size header in front so free knows the layout.
    let p = alloc_zeroed(Layout::from_size_align(n + ALIGN, ALIGN).unwrap());
    *(p as *mut usize) = n;
    p.add(ALIGN) as *mut c_void
}
unsafe extern "C" fn h_free(p: *mut c_void) {
    let base = (p as *mut u8).sub(ALIGN);
    let n = *(base as *mut usize);
    LIVE.fetch_sub(n as i32, Ordering::SeqCst);
    dealloc(base, Layout::from_size_align(n + ALIGN, ALIGN).unwrap());
}
unsafe extern "C" fn h_bus_ensure() -> bool {
    ENSURES.fetch_add(1, Ordering::SeqCst);
    lm_sensor_set_ops(&OPS.0);
    true
}
unsafe extern "C" fn h_scan(out: *mut u8, cap: usize) -> usize {
    let mut n = 0;
    for a in 0x08u8..0x78 {
        if n < cap && bus().write_read(a, &[0x75], &mut [0u8]).is_ok() {
            *out.add(n) = a;
            n += 1;
        }
    }
    n
}
/// The driver lock's depth (the driver task's FreeRTOS mutex on the device) and
/// the driver-task starts (`started`, which must run with the lock held).
static LOCK_DEPTH: AtomicI32 = AtomicI32::new(0);
static LOCK_TAKES: AtomicI32 = AtomicI32::new(0);
static STARTS: AtomicI32 = AtomicI32::new(0);
unsafe extern "C" fn h_lock(take: bool) {
    if take {
        assert_eq!(LOCK_DEPTH.fetch_add(1, Ordering::SeqCst), 0, "the driver lock is not recursive");
        LOCK_TAKES.fetch_add(1, Ordering::SeqCst);
    } else {
        assert_eq!(LOCK_DEPTH.fetch_sub(1, Ordering::SeqCst), 1, "give without take");
    }
}
unsafe extern "C" fn h_started() -> bool {
    assert_eq!(LOCK_DEPTH.load(Ordering::SeqCst), 1, "started() runs under the driver lock");
    STARTS.fetch_add(1, Ordering::SeqCst);
    true
}
static HOST: LmDrvHost = LmDrvHost {
    alloc: Some(h_alloc),
    free: Some(h_free),
    bus_ensure: Some(h_bus_ensure),
    scan: Some(h_scan),
    cycles: None,
    gpio_read: None,
    gpio_mode: None,
    lock: Some(h_lock),
    started: Some(h_started),
    uart_write: None,
    uart_read: None,
    probe: None,
};

/// The driver task's step on the device: lm_drv_poll under the driver lock.
fn poll(t: u64) -> u32 {
    unsafe {
        h_lock(true);
        let r = lm_drv_poll(t);
        h_lock(false);
        r
    }
}

fn handle(msg: CMsg) -> Option<SMsg> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 8192>::new());
    env.encode(&mut enc).unwrap();
    let frame = enc.into_writer().to_vec();
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 0, 0, out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "handle returned {n}");
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    reply.r#msg
}

fn submit(src: &str, interval_ms: u32, feed_imu: bool) -> pb::DriverState {
    let c = ledmapper_fx_compiler::compile(src).expect("driver compiles");
    let mut m = pb::SubmitDriver { r#poll_interval_ms: interval_ms, r#feed_imu: feed_imu, ..Default::default() };
    m.r#fxb.extend_from_slice(&c.fxb).unwrap();
    match handle(CMsg::SubmitDriver(m)) {
        Some(SMsg::DriverState(s)) => s,
        other => panic!("submit_driver -> {other:?}"),
    }
}

fn driver_state() -> pb::DriverState {
    match handle(CMsg::GetDriverState(pb::GetDriverState::default())) {
        Some(SMsg::DriverState(s)) => s,
        other => panic!("{other:?}"),
    }
}

fn sensors() -> pb::SensorState {
    match handle(CMsg::GetSensors(pb::GetSensors::default())) {
        Some(SMsg::SensorState(s)) => s,
        other => panic!("{other:?}"),
    }
}

const MPU_DRIVER: &str = include_str!("../../sensor/drivers/mpu6050.fx");
const MPU_FIFO_DRIVER: &str = include_str!("../../sensor/drivers/mpu6050_fifo.fx");
const TOUCH_DRIVER: &str = include_str!("../../sensor/drivers/ttp223_touch.fx");

/// A lamp swinging about x then y: (accel, gyro) raw counts at 100 Hz.
fn motion(i: usize) -> ([i16; 3], [i16; 3]) {
    let t = i as f32 * 0.01;
    let wx = (t * 2.0).sin() * 0.8; // rad/s
    let wy = (t * 1.3).cos() * 0.5;
    let k = 32.8 * 180.0 / core::f32::consts::PI;
    let ax = (t * 2.0).cos() * 0.3;
    let ay = (t * 1.3).sin() * 0.2;
    ([(ax * 4096.0) as i16, (ay * 4096.0) as i16, 4096], [(wx * k) as i16, (wy * k) as i16, 7])
}

/// One process-global player: everything in order.
#[test]
fn driver_vm_and_the_mpu6050_ab() {
    assert!(FEATURES.contains(&"drivers"));
    lm_player_init(16);
    let b = Box::leak(Box::new(FakeBus::with(FakeMpu::new(0x68, 0x68))));
    b.devs.push(FakeMpu::new(0x40, 0x00)); // some other device on the bus
    *BUS.lock().unwrap() = Some(b as *mut FakeBus as usize);
    unsafe { lm_drv_set_host(&HOST) };

    // scan_i2c sees both devices.
    match handle(CMsg::ScanI2C(pb::ScanI2c::default())) {
        Some(SMsg::I2CScanResult(r)) => assert_eq!(r.r#addresses.as_slice(), &[0x40, 0x68]),
        o => panic!("{o:?}"),
    }
    // An effect is not a driver; a driver is not an effect.
    let fx = ledmapper_fx_compiler::compile("vec3 shade(Led led) { return vec3(0.0); }").unwrap().fxb;
    let mut m = pb::SubmitDriver::default();
    m.r#fxb.extend_from_slice(&fx).unwrap();
    assert!(matches!(handle(CMsg::SubmitDriver(m)), Some(SMsg::Error(e)) if e.r#code.as_str() == "not_a_driver"));
    let drv = ledmapper_fx_compiler::compile(MPU_DRIVER).unwrap().fxb;
    assert!(!unsafe { lm_fx_load(drv.as_ptr(), drv.len()) }, "a driver is refused as an effect");

    // -- (B) the VM backend feeding the native fusion -------------------------
    // The default driver: 10 ms polls, one sample (one prefetch) each.
    let live0 = LIVE.load(Ordering::SeqCst);
    let st = submit(MPU_DRIVER, 10, true);
    assert!(st.r#running && st.r#feed_imu);
    assert_eq!(st.r#poll_interval_ms, 10);
    assert!(st.r#heap_bytes > 0);
    assert_eq!(LIVE.load(Ordering::SeqCst) - live0, st.r#heap_bytes as i32, "heap_bytes is what the driver holds");
    let mpu_heap = (st.r#heap_bytes, drv.len());
    // (A) the native path, as a reference hub fed the identical samples at the
    // IMU clock (exactly what the native FIFO drain does).
    let mut native = Hub::new(Config::default());
    native.start_external(0x68, 0x68, 0); // no bus: drive ingest directly
    let mut t = 1_000_000u64;
    const N: usize = 400;
    for i in 0..N {
        let (a, g) = motion(i);
        bus().dev().produce(a, g, 0);
        poll(t); // driver task: bus I/O, the sample queued
        unsafe { lm_drv_ingest() }; // loop task: the fusion
        native.ingest(&Raw { accel: a, gyro: g, temp: None }, 0.01);
        t += 10_000;
    }
    let agree = |what: &str, native: &Hub| {
        let vm = sensors();
        assert_eq!(vm.r#status, pb::SensorStatus::Running);
        let nat = native.snapshot();
        // Same samples, dt 10 ms on both sides (the VM side's dt comes from
        // each sample's time): the fused attitude agrees to float rounding.
        for k in 0..4 {
            assert!((vm.r#quat[k] - nat.quat[k]).abs() < 1e-4, "{what}: quat {:?} vs {:?}", vm.r#quat, nat.quat);
        }
        for k in 0..3 {
            assert!((vm.r#accel[k] - nat.accel[k]).abs() < 1e-4, "{what}");
            assert!((vm.r#gyro[k] - nat.gyro[k]).abs() < 1e-4, "{what}");
        }
    };
    agree("10 ms", &native);
    assert_eq!(sensors().r#samples as usize, N);
    let ds = driver_state();
    assert_eq!(ds.r#polls as usize, N);
    assert_eq!(ds.r#bus_errors, 0);
    assert_eq!(ds.r#last_poll.as_str(), "ok");
    assert_eq!(ds.r#bus_ops, 1, "one block read per sample (D-864)");
    let names: Vec<&str> = ds.r#exports.iter().map(|e| e.r#name.as_str()).collect();
    assert_eq!(names, ["imu_raw_accel", "imu_raw_gyro", "imu_ok"]);
    println!(
        "A/B 10 ms: {} VM instrs/poll, {} bus ops/sample, driver slot {} B heap",
        ds.r#poll_instrs_mean, ds.r#bus_ops, ds.r#heap_bytes
    );

    // -- the fused-poll variant: 20 ms, 2 FIFO samples per poll (D-869) --------
    // It replaces the default on the same hub, which keeps fusing: the native
    // reference just carries on, so the two still agree sample for sample.
    let st = submit(MPU_FIFO_DRIVER, 20, true);
    assert!(st.r#running && st.r#feed_imu);
    assert_eq!(st.r#poll_interval_ms, 20);
    poll(t - 10_000); // configures the part and resets its FIFO: no sample
    const M: usize = 200;
    for i in N..N + M {
        let (a, g) = motion(i);
        bus().dev().produce(a, g, 0); // the IMU clock: 100 Hz into the FIFO
        native.ingest(&Raw { accel: a, gyro: g, temp: None }, 0.01);
        if (i - N) % 2 == 1 {
            poll(t); // 2 frames, stamped t - 10 ms and t
            unsafe { lm_drv_ingest() };
        }
        t += 10_000;
    }
    agree("FIFO 20 ms", &native);
    assert_eq!(sensors().r#samples as usize, N + M, "100 samples/s at 50 polls/s");
    let ds = driver_state();
    assert_eq!(ds.r#polls as usize, M / 2 + 1);
    assert_eq!(ds.r#bus_errors, 0);
    assert_eq!(ds.r#last_poll.as_str(), "ok");
    assert_eq!(ds.r#bus_ops, 2, "count + one prefetch per 2 samples (native FIFO: the same)");
    let names: Vec<&str> = ds.r#exports.iter().map(|e| e.r#name.as_str()).collect();
    assert_eq!(
        names,
        [
            "imu_raw_accel",
            "imu_raw_gyro",
            "imu_raw_accel_1",
            "imu_raw_gyro_1",
            "imu_raw_accel_2",
            "imu_raw_gyro_2",
            "imu_fifo",
            "imu_ok"
        ]
    );
    println!(
        "A/B FIFO 20 ms: {} VM instrs/poll, {} bus ops/poll, driver slot {} B heap",
        ds.r#poll_instrs_mean, ds.r#bus_ops, ds.r#heap_bytes
    );
    let n0 = N + M; // samples produced so far (motion() index)

    // A late poll catches up: a poll takes up to 3 frames, so a backlog drains
    // by one frame per poll and nothing is lost.
    let s0 = sensors().r#samples;
    for i in 0..4 {
        let (a, g) = motion(n0 + i);
        bus().dev().produce(a, g, 0);
        t += 10_000;
    }
    poll(t); // 20 ms late: 4 frames waiting, 3 taken
    unsafe { lm_drv_ingest() };
    assert_eq!(sensors().r#samples, s0 + 3);
    assert_eq!(bus().dev().fifo.len(), 12, "one frame left for the next poll");
    for i in 4..6 {
        let (a, g) = motion(n0 + i);
        bus().dev().produce(a, g, 0);
        t += 10_000;
    }
    poll(t); // 3 waiting: all taken
    unsafe { lm_drv_ingest() };
    assert_eq!(sensors().r#samples, s0 + 6);
    assert!(bus().dev().fifo.is_empty());
    assert_eq!(driver_state().r#bus_errors, 0);

    // The fusion runs on the loop task, not in the poll: samples queue (up to
    // IMU_RING, then the newest drop) and land in order with their own times.
    let before = sensors().r#samples;
    for i in 0..20 {
        let (a, g) = motion(n0 + i);
        bus().dev().produce(a, g, 0);
        if i % 2 == 1 {
            poll(t);
        }
        t += 10_000;
    }
    assert_eq!(sensors().r#samples, before, "nothing fused until the loop ingests");
    unsafe { lm_drv_ingest() };
    assert_eq!(sensors().r#samples, before + 16, "IMU_RING samples queued, the rest dropped");
    unsafe { lm_drv_ingest() };
    assert_eq!(sensors().r#samples, before + 16, "drained");

    // -- a plain driver: exports reach an effect uniform through the pool -----
    poll(t);
    let st = submit(
        "export float lamp_temp \"°C\";\nvoid poll() { lamp_temp = float(i2c_read8(64, 117)) + 21.5; }",
        20,
        false,
    );
    assert!(st.r#running && !st.r#feed_imu);
    let effect = "uniform float lamp_temp : 0.0 .. 100.0 = 0.0;\nvec3 shade(Led led) { return vec3(lamp_temp / 100.0); }";
    let fxb = ledmapper_fx_compiler::compile(effect).unwrap().fxb;
    assert!(unsafe { lm_fx_load(fxb.as_ptr(), fxb.len()) });
    unsafe { lm_fx_set_active(true) };
    t += 100_000;
    poll(t); // reads 0x00 -> 21.5 °C, STAGED (the driver task never takes the player mutex)
    let shade0 = || {
        assert!(unsafe { lm_fx_update(0.0, 0.033, 0, 1) });
        let mut rgb = [0u8; 3];
        assert!(unsafe { lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()) });
        rgb[0]
    };
    assert_eq!(shade0(), 0, "not in the pool until published");
    unsafe { lm_drv_publish() }; // render's frame start (player mutex held)
    let r = shade0();
    assert!((r as i32 - 55).abs() <= 1, "lamp_temp 21.5 -> {r}");
    unsafe { lm_drv_publish() }; // nothing new staged: a no-op
    assert_eq!(shade0(), r);

    // The poll schedule is fixed-rate: a late wake (jitter) doesn't push the
    // next due time back, and the return value is the wait until it.
    let t0 = t + 20_000; // due (interval 20 ms)
    assert_eq!(poll(t0 - 1_000), 1_000, "not due yet: the wait");
    let polls = driver_state().r#polls;
    assert_eq!(poll(t0 + 3_000), 17_000, "3 ms late -> next due at t0 + 20 ms");
    assert_eq!(poll(t0 + 20_000), 20_000, "on time");
    assert_eq!(driver_state().r#polls, polls + 2);
    assert!(driver_state().r#jitter_us_max >= 3_000);
    // A whole period missed re-anchors (no burst of catch-up polls).
    assert_eq!(poll(t0 + 95_000), 20_000);
    assert_eq!(poll(t0 + 96_000), 19_000, "not due: no catch-up burst");

    // remove_driver frees it; the driver task's next step sees no driver and exits.
    match handle(CMsg::RemoveDriver(pb::RemoveDriver::default())) {
        Some(SMsg::DriverState(s)) => assert!(!s.r#running),
        o => panic!("{o:?}"),
    }
    assert_eq!(poll(t0 + 200_000), u32::MAX, "no driver: LM_DRV_NONE");
    unsafe { lm_drv_publish() }; // no driver: a no-op
    // Every submit started the driver task under the lock; every take was given back.
    assert_eq!(STARTS.load(Ordering::SeqCst), 3, "one start per successful submit");
    assert_eq!(LOCK_DEPTH.load(Ordering::SeqCst), 0);
    assert!(LOCK_TAKES.load(Ordering::SeqCst) > 0);

    // A GPIO-only driver (the TTP223 touch module of a touch lamp) costs its slot and its
    // program, sized to the program (no fixed 4 KiB buffer), and never brings the I2C
    // bus up (HITL touch-r1: binding touch took ~12 KB of a C6's heap).
    let (live0, ens0) = (LIVE.load(Ordering::SeqCst), ENSURES.load(Ordering::SeqCst));
    let touch = ledmapper_fx_compiler::compile(TOUCH_DRIVER).unwrap().fxb;
    let st = submit(TOUCH_DRIVER, 10, false);
    assert!(st.r#running);
    for k in 0..20 {
        poll(t0 + 300_000 + k * 10_000);
    }
    assert!(driver_state().r#polls > 0);
    assert_eq!(ENSURES.load(Ordering::SeqCst), ens0, "a GPIO-only driver never brings the I2C bus up");
    assert_eq!(LIVE.load(Ordering::SeqCst) - live0, st.r#heap_bytes as i32, "the touch driver holds heap_bytes");
    assert_eq!(st.r#heap_bytes as i64 - mpu_heap.0 as i64, touch.len() as i64 - mpu_heap.1 as i64, "the program costs its own size");
    assert!(touch.len() < 1024, "the touch driver is small: {} B", touch.len());
    match handle(CMsg::RemoveDriver(pb::RemoveDriver::default())) {
        Some(SMsg::DriverState(s)) => assert!(!s.r#running),
        o => panic!("{o:?}"),
    }
    assert_eq!(LIVE.load(Ordering::SeqCst), live0, "remove_driver frees the slot and the program");

    // Replacing a running driver on a heap with no room for a second slot (HITL c6-86ff9c,
    // 560+560 with the mesh on: "not enough heap for the driver VM", and the touch switch
    // was gone until a restart). The same driver sent again reuses its slot and program.
    let st = submit(TOUCH_DRIVER, 10, false);
    assert!(st.r#running);
    let held = LIVE.load(Ordering::SeqCst);
    REFUSE_FROM.store(1, Ordering::SeqCst); // nothing at all can be allocated
    let again = submit(TOUCH_DRIVER, 20, false);
    assert!(again.r#running, "the same driver again needs no new memory");
    assert_eq!(LIVE.load(Ordering::SeqCst), held, "nothing allocated, nothing lost");
    let polls = driver_state().r#polls;
    poll(t0 + 700_000);
    poll(t0 + 720_000);
    assert!(driver_state().r#polls > polls, "the replacement polls");
    // A different program that the heap can't hold is refused, and the old driver keeps running.
    let c = ledmapper_fx_compiler::compile(MPU_DRIVER).unwrap();
    let mut m = pb::SubmitDriver { r#poll_interval_ms: 10, ..Default::default() };
    m.r#fxb.extend_from_slice(&c.fxb).unwrap();
    match handle(CMsg::SubmitDriver(m)) {
        Some(SMsg::Error(e)) => assert_eq!(e.r#code.as_str(), "no_memory"),
        o => panic!("a refused replacement -> {o:?}"),
    }
    let after = driver_state();
    assert!(after.r#running, "a refused replacement leaves the old driver running");
    assert_eq!(LIVE.load(Ordering::SeqCst), held);
    poll(t0 + 740_000);
    assert!(driver_state().r#polls > after.r#polls, "and polling");
    // Room for the program but never a second slot: a different driver replaces it in its slot.
    REFUSE_FROM.store(2048, Ordering::SeqCst);
    let mpu = submit(MPU_DRIVER, 10, false);
    assert!(mpu.r#running, "a replacement never needs a second slot");
    REFUSE_FROM.store(0, Ordering::SeqCst);
    match handle(CMsg::RemoveDriver(pb::RemoveDriver::default())) {
        Some(SMsg::DriverState(s)) => assert!(!s.r#running),
        o => panic!("{o:?}"),
    }
    assert_eq!(LIVE.load(Ordering::SeqCst), live0, "every replacement freed what it replaced");
    // An I2C driver brings the bus up at its first transaction.
    let _ = submit(MPU_DRIVER, 10, false);
    poll(t0 + 600_000);
    assert!(ENSURES.load(Ordering::SeqCst) > ens0, "the MPU-6050 driver's first read brings the bus up");
    let _ = handle(CMsg::RemoveDriver(pb::RemoveDriver::default()));
}
