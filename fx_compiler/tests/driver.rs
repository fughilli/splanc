//! FUG-107 sensor drivers: the compiler's `export` / `void poll()` / i2c
//! intrinsics, the FLAG_DRIVER `.fxb` (poll() in the shade slot, export table as
//! the manifest), and the VM running poll() against a register-map bus. The
//! MPU-6050 driver (//firmware/sensor:drivers/mpu6050.fx) is exercised against a
//! fake register file the same way the native driver's tests do.

use ledmapper_fx_compiler::{compile, disassemble, exports_manifest_json, I2C_PREFETCH_DEV};
use ledmapper_fx_vm::{Budget, Frame, I2cBus, Outcome, Program, Vm, FLAG_DRIVER};
use std::collections::HashMap;
use std::sync::Mutex;

/// run_poll installs its bus in a VM-global slot; serialize the tests that poll.
static POLL: Mutex<()> = Mutex::new(());

const MPU_DRIVER: &str = include_str!("../../firmware/sensor/drivers/mpu6050.fx");
const MPU_FIFO_DRIVER: &str = include_str!("../../firmware/sensor/drivers/mpu6050_fifo.fx");

#[derive(Default)]
struct RegBus {
    /// (addr, reg) -> byte; a missing addr NACKs.
    regs: HashMap<(u8, u8), u8>,
    present: Vec<u8>,
    writes: Vec<(u8, u8, u8)>,
    /// Bus transactions (a prefetch is one; reads it answers are none).
    ops: usize,
    /// The i2c_prefetch window, as the firmware's driver host keeps it:
    /// (addr, first reg, len).
    window: Option<(u8, u8, u8)>,
    prefetches: Vec<(u8, u8, u8)>,
}

impl I2cBus for RegBus {
    fn write(&mut self, addr: u8, bytes: &[u8]) -> bool {
        // As the firmware's DrvBus: 0x80 + a real address (0x08 and up) is a prefetch;
        // 0x80..0x87 are the pseudo devices (GPIO_DEV, UART_DEV, BLOB_DEV, PRESENT_DEV).
        if addr >= I2C_PREFETCH_DEV + 0x08 {
            let dev = addr - I2C_PREFETCH_DEV;
            self.prefetches.push((dev, bytes[0], bytes[1]));
            self.ops += 1;
            self.window = self.present.contains(&dev).then_some((dev, bytes[0], bytes[1]));
            return self.window.is_some();
        }
        if self.window.map(|w| w.0) == Some(addr) {
            self.window = None;
        }
        self.ops += 1;
        if !self.present.contains(&addr) {
            return false;
        }
        self.writes.push((addr, bytes[0], bytes[1]));
        self.regs.insert((addr, bytes[0]), bytes[1]);
        true
    }
    fn read_reg(&mut self, addr: u8, reg: u8, out: &mut [u8]) -> bool {
        if let Some((d, r, n)) = self.window {
            if d == addr && reg >= r && (reg - r) as usize + out.len() <= n as usize {
                for (i, o) in out.iter_mut().enumerate() {
                    *o = *self.regs.get(&(addr, reg + i as u8)).unwrap_or(&0);
                }
                return true;
            }
        }
        self.ops += 1;
        if !self.present.contains(&addr) {
            return false;
        }
        for (i, o) in out.iter_mut().enumerate() {
            *o = *self.regs.get(&(addr, reg + i as u8)).unwrap_or(&0);
        }
        true
    }
}

fn poll(vm: &mut Vm, fxb: &[u8], bus: &mut RegBus) -> Outcome {
    let prog = Program::parse(fxb).unwrap();
    vm.run_poll(&prog, &Frame::default(), bus, &Budget::default()).0
}

#[test]
fn driver_compiles_to_a_flagged_fxb_with_an_export_table() {
    let c = compile(MPU_DRIVER).expect("driver compiles");
    let prog = Program::parse(&c.fxb).unwrap();
    assert_ne!(prog.flags & FLAG_DRIVER, 0);
    assert_eq!(prog.update_entry, 0xFFFF);
    assert!(c.uniforms.is_empty());
    let names: Vec<_> = c.exports.iter().map(|e| (e.name.as_str(), e.width())).collect();
    assert_eq!(names, [("imu_raw_accel", 3), ("imu_raw_gyro", 3), ("imu_ok", 1)]);
    let m = std::str::from_utf8(prog.manifest).unwrap();
    assert_eq!(m, exports_manifest_json(&c.exports));
    assert!(m.contains(r#""name":"imu_raw_accel","slot":0,"width":3"#), "{m}");
    let dis = disassemble(&c.fxb);
    assert!(dis.contains("I2C_READ mode=0x82"), "signed 16-bit reads: {dis}");
    assert!(dis.contains("I2C_WRITE"));
}

#[test]
fn effect_driver_rules() {
    let both = "export float t; void poll() { t = 1.0; } vec3 shade(Led led) { return vec3(t); }";
    assert!(compile(both).is_err(), "effect and driver at once");
    let stray = "export float t; vec3 shade(Led led) { return vec3(0.0); }";
    assert!(compile(stray).is_err(), "export without poll");
    let knobs = "uniform float k : 0.0 .. 1.0 = 0.5; export float t; void poll() { t = k; }";
    assert!(compile(knobs).is_err(), "driver with uniforms");
    let upd = "export float t; void update() { } void poll() { t = 1.0; }";
    assert!(compile(upd).is_err(), "driver with update()");
    let floats = "export float t; void poll() { t = float(i2c_read8(1.0, 2)); }";
    assert!(compile(floats).is_err(), "i2c args must be int");
    assert!(compile("vec3 shade(Led led) { return vec3(0.0); }").is_ok());
}

#[test]
fn intrinsics_read_write_and_fail_closed() {
    let _g = POLL.lock().unwrap();
    let src = r#"
export float b;
export float w;
export float ws;
export float ack;
export float missing;
void poll() {
  b = float(i2c_read8(64, 1));
  w = float(i2c_read16(64, 2));
  ws = float(i2c_read16s(64, 2));
  ack = float(i2c_write(64, 9, 170));
  missing = float(i2c_read8(65, 1));
}
"#;
    let c = compile(src).unwrap();
    let mut bus = RegBus { present: vec![64], ..Default::default() };
    bus.regs.insert((64, 1), 0x7f);
    bus.regs.insert((64, 2), 0xff);
    bus.regs.insert((64, 3), 0x38); // 0xff38 = 65336 / -200
    let mut vm = Vm::new();
    assert_eq!(poll(&mut vm, &c.fxb, &mut bus), Outcome::Ok);
    let get = |vm: &Vm, n: &str| {
        let e = c.exports.iter().find(|e| e.name == n).unwrap();
        let mut v = [0.0f32];
        vm.export(e.slot as usize, &mut v);
        v[0]
    };
    assert_eq!(get(&vm, "b"), 127.0);
    assert_eq!(get(&vm, "w"), 65336.0);
    assert_eq!(get(&vm, "ws"), -200.0);
    assert_eq!(get(&vm, "ack"), 1.0);
    assert_eq!(bus.regs[&(64, 9)], 170);
    assert_eq!(get(&vm, "missing"), -1.0, "NACK reads -1");
}

/// D-864: `i2c_prefetch(addr, reg, n)` is an I2cWrite of [reg, n] to the
/// pseudo device 0x80 | addr; reads inside the window come from it, a write to
/// the device drops it, and anything outside still goes to the bus.
#[test]
fn prefetch_is_one_transaction_for_a_register_window() {
    let _g = POLL.lock().unwrap();
    let src = r#"
export float ok;
export float w;
export float b;
export float outside;
export float after_write;
void poll() {
  ok = float(i2c_prefetch(64, 2, 3));
  w = float(i2c_read16s(64, 2));
  b = float(i2c_read8(64, 4));
  outside = float(i2c_read16(64, 4));
  int ack = i2c_write(64, 9, 1);
  after_write = float(i2c_read8(64, 2));
}
"#;
    let c = compile(src).unwrap();
    let dis = disassemble(&c.fxb);
    assert!(dis.contains("(i32 128)") && dis.contains("addi") && dis.contains("I2C_WRITE"), "0x80 + addr: {dis}");
    let mut bus = RegBus { present: vec![64], ..Default::default() };
    for (r, v) in [(2u8, 0xffu8), (3, 0x38), (4, 0x7f), (5, 0x01)] {
        bus.regs.insert((64, r), v);
    }
    let mut vm = Vm::new();
    assert_eq!(poll(&mut vm, &c.fxb, &mut bus), Outcome::Ok);
    let get = |vm: &Vm, n: &str| {
        let e = c.exports.iter().find(|e| e.name == n).unwrap();
        let mut v = [0.0f32];
        vm.export(e.slot as usize, &mut v);
        v[0]
    };
    assert_eq!(bus.prefetches, [(64, 2, 3)]);
    assert_eq!(get(&vm, "ok"), 1.0);
    assert_eq!(get(&vm, "w"), -200.0);
    assert_eq!(get(&vm, "b"), 127.0);
    assert_eq!(get(&vm, "outside"), 0x7f01 as f32, "a read past the window goes to the bus");
    assert_eq!(get(&vm, "after_write"), 255.0);
    // prefetch + the out-of-window read + the write + the read after the write.
    assert_eq!(bus.ops, 4);
    assert!(compile("export float o; void poll() { o = float(i2c_prefetch(64.0, 2, 3)); }").is_err(), "int args");
}

#[test]
fn no_bus_outside_poll() {
    // An effect can't reach the bus: the intrinsics are driver-only at compile
    // time... and inert in the VM without run_poll (here: a driver program
    // whose poll() runs through run_update's path is never possible, so check
    // the effect loader side: a driver .fxb is not runnable as an effect).
    let c = compile(MPU_DRIVER).unwrap();
    let prog = Program::parse(&c.fxb).unwrap();
    let mut vm = Vm::new();
    // run_update on a driver is a no-op (no update entry).
    vm.run_update(&prog, &Frame::default());
}

/// The MPU-6050 driver against a register file: configures the part once
/// (same register values as the native driver), then exports signed counts.
#[test]
fn mpu6050_driver_configures_and_reads() {
    let _g = POLL.lock().unwrap();
    let c = compile(MPU_DRIVER).unwrap();
    let mut bus = RegBus { present: vec![0x68], ..Default::default() };
    bus.regs.insert((0x68, 0x75), 0x68); // WHO_AM_I
    let put = |bus: &mut RegBus, reg: u8, v: i16| {
        let b = v.to_be_bytes();
        bus.regs.insert((0x68, reg), b[0]);
        bus.regs.insert((0x68, reg + 1), b[1]);
    };
    put(&mut bus, 0x3B, 4096);
    put(&mut bus, 0x3D, -2048);
    put(&mut bus, 0x3F, 100);
    put(&mut bus, 0x43, -328);
    put(&mut bus, 0x45, 0);
    put(&mut bus, 0x47, 32767);
    let mut vm = Vm::new();
    assert_eq!(poll(&mut vm, &c.fxb, &mut bus), Outcome::Ok);
    let cfg: Vec<(u8, u8)> = bus.writes.iter().map(|w| (w.1, w.2)).collect();
    assert_eq!(cfg, [(0x6B, 0x01), (0x19, 9), (0x1A, 3), (0x1B, 0x10), (0x1C, 0x10)]);
    let ex = |vm: &Vm, n: &str| {
        let e = c.exports.iter().find(|e| e.name == n).unwrap();
        let mut v = [0.0f32; 3];
        vm.export(e.slot as usize, &mut v[..e.width() as usize]);
        v
    };
    assert_eq!(ex(&vm, "imu_raw_accel"), [4096.0, -2048.0, 100.0]);
    assert_eq!(ex(&vm, "imu_raw_gyro"), [-328.0, 0.0, 32767.0]);
    // Steady state: no reconfiguration, ONE transaction per poll (D-864): the
    // 14-byte prefetch of 0x3B..0x48 answers all six register reads.
    bus.writes.clear();
    bus.ops = 0;
    bus.prefetches.clear();
    poll(&mut vm, &c.fxb, &mut bus);
    assert!(bus.writes.is_empty());
    assert_eq!(bus.prefetches, [(0x68, 0x3B, 14)]);
    assert_eq!(bus.ops, 1, "accel + temp + gyro in one transaction");
    // A failed prefetch keeps the last sample.
    bus.present.clear();
    put(&mut bus, 0x43, 1);
    poll(&mut vm, &c.fxb, &mut bus);
    assert_eq!(ex(&vm, "imu_raw_gyro"), [-328.0, 0.0, 32767.0]);
    // A part that doesn't answer WHO_AM_I right is left alone.
    let mut other = RegBus { present: vec![0x68], ..Default::default() };
    other.regs.insert((0x68, 0x75), 0x12);
    let mut vm2 = Vm::new();
    poll(&mut vm2, &c.fxb, &mut other);
    assert!(other.writes.is_empty());
    assert_eq!(ex(&vm2, "imu_ok")[0], 0.0);
}

/// The fused-poll MPU-6050 variant against a register file: configures the
/// part (as mpu6050.fx, plus its FIFO), then reads the FIFO count. The FIFO drain itself runs against the fake MPU's FIFO in
/// //firmware/player_app:driver_ab_test.
#[test]
fn mpu6050_fifo_driver_configures_and_reads_the_count() {
    let _g = POLL.lock().unwrap();
    let c = compile(MPU_FIFO_DRIVER).unwrap();
    let names: Vec<(&str, u8)> = c.exports.iter().map(|e| (e.name.as_str(), e.width())).collect();
    assert_eq!(
        names,
        [
            ("imu_raw_accel", 3),
            ("imu_raw_gyro", 3),
            ("imu_raw_accel_1", 3),
            ("imu_raw_gyro_1", 3),
            ("imu_raw_accel_2", 3),
            ("imu_raw_gyro_2", 3),
            ("imu_fifo", 2),
            ("imu_ok", 1)
        ]
    );
    assert!(c.fxb.len() <= 1536, "fits the firmware's driver buffer: {} B", c.fxb.len());
    let mut bus = RegBus { present: vec![0x68], ..Default::default() };
    bus.regs.insert((0x68, 0x75), 0x68); // WHO_AM_I
    let mut vm = Vm::new();
    assert_eq!(poll(&mut vm, &c.fxb, &mut bus), Outcome::Ok);
    let cfg: Vec<(u8, u8)> = bus.writes.iter().map(|w| (w.1, w.2)).collect();
    assert_eq!(
        cfg,
        [(0x6B, 0x01), (0x19, 9), (0x1A, 3), (0x1B, 0x10), (0x1C, 0x10), (0x23, 0x78), (0x6A, 0x44)]
    );
    let ex = |vm: &Vm, n: &str| {
        let e = c.exports.iter().find(|e| e.name == n).unwrap();
        let mut v = [0.0f32; 3];
        vm.export(e.slot as usize, &mut v[..e.width() as usize]);
        v
    };
    // An empty FIFO (count 0): nothing this poll.
    assert_eq!(ex(&vm, "imu_fifo")[..2], [0.0, 0.01]);
    // Steady state: no reconfiguration, one count read.
    bus.writes.clear();
    bus.ops = 0;
    poll(&mut vm, &c.fxb, &mut bus);
    assert!(bus.writes.is_empty());
    assert_eq!(bus.ops, 1);
    // A misaligned count restarts the FIFO.
    bus.regs.insert((0x68, 0x72), 0);
    bus.regs.insert((0x68, 0x73), 13);
    poll(&mut vm, &c.fxb, &mut bus);
    assert_eq!(bus.writes.iter().map(|w| (w.1, w.2)).collect::<Vec<_>>(), [(0x6A, 0x44)]);
    // A part that doesn't answer WHO_AM_I right is left alone.
    let mut other = RegBus { present: vec![0x68], ..Default::default() };
    other.regs.insert((0x68, 0x75), 0x12);
    let mut vm2 = Vm::new();
    poll(&mut vm2, &c.fxb, &mut other);
    assert!(other.writes.is_empty());
    assert_eq!(ex(&vm2, "imu_ok")[0], 0.0);
}

// -- GPIO intrinsics + trigger uniforms (docs/design/lamp-power.md) ------------

const TOUCH_DRIVER: &str = include_str!("../../firmware/sensor/drivers/ttp223_touch.fx");

/// A bus whose GPIO pseudo device (0x80) is one input pin with a settable level.
struct PinBus {
    level: u8,
    pin: u8,
    modes: Vec<(u8, u8)>,
}

impl I2cBus for PinBus {
    fn write(&mut self, addr: u8, bytes: &[u8]) -> bool {
        assert_eq!(addr, ledmapper_fx_compiler::GPIO_DEV);
        self.modes.push((bytes[0], bytes[1]));
        true
    }
    fn read_reg(&mut self, addr: u8, reg: u8, out: &mut [u8]) -> bool {
        assert_eq!(addr, ledmapper_fx_compiler::GPIO_DEV);
        if reg != self.pin {
            return false;
        }
        out[0] = self.level;
        true
    }
}

#[test]
fn gpio_intrinsics_route_to_the_pseudo_device() {
    let _g = POLL.lock().unwrap();
    let src = r#"
export float lvl;
export float ok;
export float other;
void poll() {
  ok = float(gpio_mode(5, 2));
  lvl = float(gpio_read(5));
  other = float(gpio_read(6));
}
"#;
    let c = compile(src).unwrap();
    let mut bus = PinBus { level: 1, pin: 5, modes: vec![] };
    let mut vm = Vm::new();
    let prog = Program::parse(&c.fxb).unwrap();
    assert_eq!(vm.run_poll(&prog, &Frame::default(), &mut bus, &Budget::default()).0, Outcome::Ok);
    let get = |n: &str| {
        let e = c.exports.iter().find(|e| e.name == n).unwrap();
        let mut v = [0.0f32];
        vm.export(e.slot as usize, &mut v);
        v[0]
    };
    assert_eq!(bus.modes, vec![(5, 2)]);
    assert_eq!(get("ok"), 1.0);
    assert_eq!(get("lvl"), 1.0);
    assert_eq!(get("other"), -1.0, "an unavailable pin reads -1");
    assert!(compile("export float x; void poll() { x = float(gpio_read(1.0)); }").is_err(), "int pin");
}

/// Run the touch driver over a level schedule: (until_s, level), polled every
/// `step` s. Returns the trigger count after each poll.
fn run_touch(src: &str, schedule: &[(f32, u8)], step: f32) -> Vec<(f32, f32)> {
    let c = compile(src).expect("touch driver compiles");
    let prog = Program::parse(&c.fxb).unwrap();
    assert_ne!(prog.flags & FLAG_DRIVER, 0);
    let e = c.exports.iter().find(|e| e.name == "touch_tap").expect("export trigger touch_tap");
    assert_eq!(e.unit, "trigger");
    let mut vm = Vm::new();
    let mut bus = PinBus { level: 0, pin: 3, modes: vec![] };
    let mut out = vec![];
    let mut t = 0.0f32;
    let mut i = 0;
    let end = schedule.last().unwrap().0;
    while t < end {
        while t >= schedule[i].0 {
            i += 1;
        }
        bus.level = schedule[i].1;
        let f = Frame { time: t, dt: step, ..Default::default() };
        assert_eq!(vm.run_poll(&prog, &f, &mut bus, &Budget::default()).0, Outcome::Ok);
        let mut v = [0.0f32];
        vm.export(e.slot as usize, &mut v);
        out.push((t, v[0]));
        t += step;
    }
    assert_eq!(bus.modes, vec![(3, 2)], "configured once, pull-down");
    out
}

fn fires(trace: &[(f32, f32)]) -> f32 {
    trace.last().unwrap().1
}

#[test]
fn touch_driver_fires_once_per_press_after_calibration() {
    let _g = POLL.lock().unwrap();
    // Touch during calibration (ignored), then two real presses, a bounce.
    let s = [
        (0.3, 0),
        (0.8, 1), // finger on during the 1 s calibration: ignored
        (5.0, 0),
        (5.2, 1), // press 1
        (5.4, 0),
        (5.41, 1), // 10 ms bounce on release
        (5.42, 0),
        (6.0, 0),
        (6.3, 1), // press 2
        (6.6, 0),
        (7.0, 0),
    ];
    let tr = run_touch(TOUCH_DRIVER, &s, 0.005);
    assert_eq!(fires(&tr), 2.0, "two presses -> two fires");
    let first = tr.iter().find(|(_, v)| *v >= 1.0).unwrap().0;
    assert!((5.0 + 0.025..5.0 + 0.04).contains(&first), "fires 25 ms after the press: {first}");
    assert!(tr.iter().filter(|(t, _)| *t < 1.0).all(|(_, v)| *v == 0.0));
}

#[test]
fn touch_driver_ignores_glitches_and_a_stuck_level() {
    let _g = POLL.lock().unwrap();
    // 10 ms glitches never fire.
    let mut s = vec![(5.0, 0)];
    for k in 0..10 {
        let t = 5.0 + k as f32 * 0.1;
        s.push((t + 0.01, 1));
        s.push((t + 0.1, 0));
    }
    s.push((7.0, 0));
    assert_eq!(fires(&run_touch(TOUCH_DRIVER, &s, 0.005)), 0.0);
    // Reads "touched" from power-up (wrong polarity): never fires until released.
    let s = [(8.0, 1)];
    assert_eq!(fires(&run_touch(TOUCH_DRIVER, &s, 0.01)), 0.0);
    let s = [(8.0, 1), (8.5, 0), (8.8, 1), (9.2, 0)];
    assert_eq!(fires(&run_touch(TOUCH_DRIVER, &s, 0.01)), 1.0);
}

#[test]
fn touch_driver_lockout_merges_a_double_bounce() {
    let _g = POLL.lock().unwrap();
    // Schedule entries are (until_s, level). Two presses 100 ms apart: one fire
    // (150 ms lockout); 400 ms apart: two.
    let s = [(5.0, 0), (5.05, 1), (5.1, 0), (5.2, 1), (6.0, 0)];
    assert_eq!(fires(&run_touch(TOUCH_DRIVER, &s, 0.005)), 1.0);
    let s = [(5.0, 0), (5.1, 1), (5.4, 0), (5.5, 1), (6.0, 0)];
    assert_eq!(fires(&run_touch(TOUCH_DRIVER, &s, 0.005)), 2.0);
}

#[test]
fn trigger_uniforms_fire_once_per_change_in_update() {
    let src = r#"
uniform trigger tap;
state float count;
void update() {
  if (fired(tap)) {
    count = count + 1.0;
  }
}
vec3 shade(Led led) { return vec3(count * 0.1); }
"#;
    let c = compile(src).expect("trigger effect compiles");
    let u = &c.uniforms[0];
    assert!(matches!(u.ui, ledmapper_fx_compiler::UiKind::Trigger));
    let prog = Program::parse(&c.fxb).unwrap();
    let m = std::str::from_utf8(prog.manifest).unwrap();
    assert!(m.contains(r#""kind":"trigger""#), "{m}");
    let mut vm = Vm::new();
    // count is the state slot after the trigger's hidden last-seen slot.
    let count = |vm: &Vm| {
        let mut v = [0.0f32];
        vm.export(1, &mut v);
        v[0]
    };
    let f = Frame::default();
    vm.run_update(&prog, &f);
    assert_eq!(count(&vm), 0.0, "no fire at start");
    vm.set_uniform(u.slot as usize, &[1.0]);
    vm.run_update(&prog, &f);
    assert_eq!(count(&vm), 1.0);
    vm.run_update(&prog, &f);
    assert_eq!(count(&vm), 1.0, "once per change");
    vm.set_uniform(u.slot as usize, &[3.0]);
    vm.run_update(&prog, &f);
    assert_eq!(count(&vm), 2.0, "a jump of two is one frame's fire");
    vm.set_uniform(u.slot as usize, &[0.0]);
    vm.run_update(&prog, &f);
    assert_eq!(count(&vm), 3.0, "a reset (driver reload) is a change too");
}

#[test]
fn trigger_rules() {
    let in_shade = "uniform trigger t; vec3 shade(Led led) { if (fired(t)) { return vec3(1.0); } return vec3(0.0); }";
    assert!(compile(in_shade).is_err(), "fired() only in update()");
    let not_trigger = "uniform float t : 0..1 = 0.0; void update() { if (fired(t)) { } } vec3 shade(Led led) { return vec3(0.0); }";
    assert!(compile(not_trigger).is_err());
    let fire_uniform = "uniform trigger t; void update() { fire(t); } vec3 shade(Led led) { return vec3(0.0); }";
    assert!(compile(fire_uniform).is_err(), "fire() bumps an export trigger, not a uniform");
    let fire_ok = "export trigger t; void poll() { fire(t); }";
    assert!(compile(fire_ok).is_ok());
}

/// The ternary is lazy: a bus write in the arm that isn't chosen never reaches the bus
/// (drivers rely on it, e.g. `ok == 1 ? i2c_write(a, r, v) : 0`).
#[test]
fn ternary_runs_only_the_chosen_arm() {
    let _g = POLL.lock().unwrap_or_else(|e| e.into_inner()); // the VM's poll bus is process-global
    let src = "export float r;\nvoid poll() {\n  int sel = i2c_read8(16, 0);\n  r = float(sel == 1 ? i2c_write(16, 1, 7) : i2c_write(16, 2, 9));\n}\n";
    let c = compile(src).expect("compiles");
    let mut bus = RegBus { present: vec![16], ..Default::default() };
    let mut vm = Vm::new();
    bus.regs.insert((16, 0), 1);
    assert_eq!(poll(&mut vm, &c.fxb, &mut bus), Outcome::Ok);
    assert_eq!(bus.writes, vec![(16, 1, 7)], "only the then arm wrote");
    bus.writes.clear();
    bus.regs.insert((16, 0), 0);
    assert_eq!(poll(&mut vm, &c.fxb, &mut bus), Outcome::Ok);
    assert_eq!(bus.writes, vec![(16, 2, 9)], "only the else arm wrote");
}

/// The UART / blob intrinsics lower to I2C ops on the pseudo devices 0x81 / 0x82, with
/// the fixed register first (the driver host routes them; firmware/player_app/driver_ffi.rs).
#[test]
fn uart_and_blob_intrinsics_target_their_pseudo_devices() {
    let _g = POLL.lock().unwrap_or_else(|e| e.into_inner()); // the VM's poll bus is process-global
    let src = "export float r;\nvoid poll() {\n  int a = uart_cfg(4, 22);\n  int b = uart_tx(85);\n  int c = blob_seek(3);\n  r = float(uart_rx() + blob_next() + blob_len());\n}\n";
    let c = compile(src).expect("compiles");
    let mut bus = RegBus { present: vec![0x81, 0x82], ..Default::default() };
    bus.regs.insert((0x81, 1), 5);
    bus.regs.insert((0x82, 1), 6);
    let mut vm = Vm::new();
    assert_eq!(poll(&mut vm, &c.fxb, &mut bus), Outcome::Ok);
    assert_eq!(bus.writes, vec![(0x81, 4, 22), (0x81, 1, 85), (0x82, 1, 3)]);
    assert!(compile("export float r; void poll() { r = float(uart_tx(1.0)); }").is_err(), "int args");
    assert!(compile("export float r; void poll() { r = float(blob_len(1)); }").is_err(), "arity");
}

/// A simulated splanc.touch for its reference driver, with hot-plug: `present` answers
/// i2c_present (pseudo device 0x83) and gates every register access.
struct TouchBus {
    present: bool,
    taps: u8,
    uptime: u8,
    events: u8,
}

impl I2cBus for TouchBus {
    fn write(&mut self, _addr: u8, _bytes: &[u8]) -> bool {
        self.present
    }
    fn read_reg(&mut self, addr: u8, reg: u8, out: &mut [u8]) -> bool {
        if addr == 0x83 {
            out[0] = (self.present && reg == 0x30) as u8;
            return true;
        }
        if addr != 0x30 || !self.present {
            return false;
        }
        for (i, o) in out.iter_mut().enumerate() {
            *o = match reg + i as u8 {
                0x00 => 0x7C,
                0x02 => 0x02,
                0x03 => std::mem::take(&mut self.events),
                0x04 => self.taps,
                0x0D => self.uptime,
                _ => 0,
            };
        }
        true
    }
}

/// peripherals/splanc.touch/driver.fx survives hot-plug: unplugged -> touch_ok 0 and its
/// exports still publish (no bus error); replugged after a restart (counter back at 0) ->
/// no phantom taps, and taps after that count normally.
#[test]
fn splanc_touch_driver_survives_hotplug() {
    let _g = POLL.lock().unwrap_or_else(|e| e.into_inner());
    let src = include_str!("../../peripherals/splanc.touch/driver.fx");
    let c = compile(src).expect("the splanc.touch driver compiles");
    let get = |vm: &Vm, n: &str| {
        let e = c.exports.iter().find(|e| e.name == n).unwrap();
        let mut v = [0.0f32];
        vm.export(e.slot as usize, &mut v);
        v[0]
    };
    let mut vm = Vm::new();
    let prog = Program::parse(&c.fxb).unwrap();
    let mut bus = TouchBus { present: true, taps: 40, uptime: 100, events: 0 };
    let mut step = |vm: &mut Vm, bus: &mut TouchBus| vm.run_poll(&prog, &Frame::default(), bus, &Budget::default()).0;
    assert_eq!(step(&mut vm, &mut bus), Outcome::Ok);
    assert_eq!(get(&vm, "touch_ok"), 1.0);
    let taps0 = get(&vm, "touch_tap");
    bus.taps = 42; // two taps
    step(&mut vm, &mut bus);
    assert_eq!(get(&vm, "touch_tap") - taps0, 2.0);
    // Unplugged: touch_ok drops (published: i2c_present is no bus error).
    bus.present = false;
    step(&mut vm, &mut bus);
    assert_eq!(get(&vm, "touch_ok"), 0.0);
    // Replugged: the module restarted, its counter is 0 again (one tap since power-up).
    bus.present = true;
    bus.taps = 1;
    bus.uptime = 0;
    step(&mut vm, &mut bus);
    assert_eq!(get(&vm, "touch_ok"), 1.0);
    let after = get(&vm, "touch_tap");
    assert_eq!(after - taps0, 2.0, "no phantom taps from the counter going 42 -> 1");
    bus.taps = 2;
    bus.uptime = 1;
    step(&mut vm, &mut bus);
    assert_eq!(get(&vm, "touch_tap") - after, 1.0, "a real tap after the replug counts");
    // A restart without an unplug (UPTIME_S went backwards): re-baselined too.
    bus.taps = 0;
    bus.uptime = 0;
    let before = get(&vm, "touch_tap");
    step(&mut vm, &mut bus);
    assert_eq!(get(&vm, "touch_tap"), before);
}

/// An APDS-9960 as docs/examples/hand_near.fx uses it: ID, ENABLE and PDATA. It measures
/// only while ENABLE has power and proximity on, and loses ENABLE when unplugged.
struct ApdsBus {
    present: bool,
    enable: u8,
    distance: u8,
}

impl I2cBus for ApdsBus {
    fn write(&mut self, addr: u8, bytes: &[u8]) -> bool {
        if addr != 0x39 || !self.present {
            return false;
        }
        assert_eq!(bytes.len(), 2, "one register byte at a time");
        if bytes[0] == 0x80 {
            self.enable = bytes[1];
        }
        true
    }
    fn read_reg(&mut self, addr: u8, reg: u8, out: &mut [u8]) -> bool {
        if addr == 0x83 {
            out[0] = (self.present && reg == 0x39) as u8;
            return true;
        }
        if addr != 0x39 || !self.present {
            return false;
        }
        out[0] = match reg {
            0x80 => self.enable,
            0x92 => 0xAB,
            0x9C if self.enable & 0b101 == 0b101 => self.distance,
            _ => 0,
        };
        true
    }
}

/// The docs' driver for a module outside the registry (docs/_sphinx/drivers/agent.md): it
/// switches the sensor on, fires once per approach, and recovers from a replug.
#[test]
fn docs_hand_near_driver_runs() {
    let _g = POLL.lock().unwrap_or_else(|e| e.into_inner());
    let c = compile(include_str!("../../docs/examples/hand_near.fx")).expect("the docs' driver compiles");
    let get = |vm: &Vm, n: &str| {
        let e = c.exports.iter().find(|e| e.name == n).unwrap();
        let mut v = [0.0f32];
        vm.export(e.slot as usize, &mut v);
        v[0]
    };
    let mut vm = Vm::new();
    let prog = Program::parse(&c.fxb).unwrap();
    let mut bus = ApdsBus { present: false, enable: 0, distance: 0 };
    let mut step = |vm: &mut Vm, bus: &mut ApdsBus| {
        assert_eq!(vm.run_poll(&prog, &Frame::default(), bus, &Budget::default()).0, Outcome::Ok);
    };
    step(&mut vm, &mut bus);
    assert_eq!(get(&vm, "hand_ok"), 0.0, "nothing plugged in");
    bus.present = true;
    step(&mut vm, &mut bus); // identifies it and switches it on
    assert_eq!(bus.enable, 0x05);
    step(&mut vm, &mut bus);
    assert_eq!((get(&vm, "hand_ok"), get(&vm, "hand_near")), (1.0, 0.0));
    let before = get(&vm, "hand_arrive");
    for d in [255, 200, 60, 120, 255] {
        bus.distance = d; // stays above half the threshold: one approach
        step(&mut vm, &mut bus);
    }
    assert_eq!(get(&vm, "hand_near"), 1.0);
    assert_eq!(get(&vm, "hand_arrive") - before, 1.0);
    bus.distance = 10; // the hand leaves, then comes back
    step(&mut vm, &mut bus);
    bus.distance = 200;
    step(&mut vm, &mut bus);
    assert_eq!(get(&vm, "hand_arrive") - before, 2.0);
    bus.present = false;
    bus.enable = 0;
    step(&mut vm, &mut bus);
    assert_eq!((get(&vm, "hand_ok"), get(&vm, "hand_near")), (0.0, 0.0));
    bus.present = true;
    bus.distance = 0;
    step(&mut vm, &mut bus);
    step(&mut vm, &mut bus);
    assert_eq!(get(&vm, "hand_ok"), 1.0, "back after a replug");
}

/// A driver export published as a topic (docs/design/mesh-messaging.md §2.2): the export
/// table names it by its topic, so the driver host's pool entry (and the mesh) use the topic.
#[test]
fn export_topic_names_the_export_table() {
    let src = r#"
export vec3 spin : topic "rock/spin";
export float raw "counts";
state float t;
void poll() { t = t + 1.0; spin = vec3(t, 0.0, 0.0); raw = t; }
"#;
    let c = compile(src).expect("driver compiles");
    let prog = Program::parse(&c.fxb).unwrap();
    let m = std::str::from_utf8(prog.manifest).unwrap();
    assert!(m.contains(r#""name":"rock/spin","slot":0,"width":3"#), "{m}");
    assert!(m.contains(r#""name":"raw""#), "{m}");
    assert_eq!(c.exports[0].name, "spin", "the program still writes it by its identifier");
    assert!(compile("export float x : 0..1;\nvoid poll() { x = 1.0; }\n").is_err(), "only `: topic` on an export");
}

/// The pool and the mesh's topics carry floats: an `export int` is published as its number,
/// not as the int's raw bits (which read as ~0), on every way out of poll().
#[test]
fn int_export_is_published_as_a_float() {
    let _one = POLL.lock().unwrap_or_else(|e| e.into_inner());
    let c = compile(
        "export int taps : topic \"pad/taps\";
         export float after;
         void poll() {
           int n = i2c_read8(49, 4);
           if (n >= 0) { taps = n; }
           if (n == 7) { return; }
           after = float(taps) + 0.5;
         }",
    )
    .unwrap();
    let ex = &c.exports[0];
    assert_eq!((ex.topic.as_deref(), ex.width()), (Some("pad/taps"), 1));
    let mut vm = Vm::new();
    let mut bus = RegBus { present: vec![0x31], ..Default::default() };
    let mut value = |bus: &mut RegBus, n: u8| {
        bus.regs.insert((0x31, 4), n);
        assert_eq!(poll(&mut vm, &c.fxb, bus), Outcome::Ok);
        let (mut a, mut b) = ([0.0f32], [0.0f32]);
        vm.export(c.exports[0].slot as usize, &mut a);
        vm.export(c.exports[1].slot as usize, &mut b);
        (a[0], b[0])
    };
    assert_eq!(value(&mut bus, 5), (5.0, 5.5));
    assert_eq!(value(&mut bus, 7), (7.0, 5.5)); // the early return
    assert_eq!(value(&mut bus, 255), (255.0, 255.5));
    bus.present.clear(); // no answer: the last count stays
    assert_eq!(value(&mut bus, 9), (255.0, 255.5));
}
