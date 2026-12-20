//! The I2C firmware updater (firmware/sensor/drivers/i2c_dfu.fx) end to end through the C
//! ABI, against a simulated splanc.touch on the sensor bus: the app (WHO_AM_I 0x7C) resets
//! into the bootloader on COMMAND 0xB1, and the bootloader (WHO_AM_I 0x7D) behaves as
//! peripherals/splanc.touch/bootloader/boot.c: ADDR / DATA / FILL / COMMAND / RESULT, 64 B
//! page writes into APPCODE only, the app-state flag that a cut update leaves set, BOOT.
//! Cases: a clean update, a power cut mid-update then a rerun from the bootloader, a
//! module that corrupts a page (read-back mismatch), and nothing at the address.

use core::ffi::c_void;
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_drv_poll, lm_drv_set_host, lm_player_handle, lm_player_init, lm_sensor_set_ops, LmDrvHost, LmI2cOps,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;
use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::sync::Mutex;

const DFU: &str = include_str!("../../sensor/drivers/i2c_dfu.fx");
const ADDR: u8 = 0x30;
const APP_START: usize = 0x400;
const FLASH: usize = 0x4000;

#[derive(PartialEq, Clone, Copy, Debug)]
enum Mode {
    App,
    Boot,
    Off,
}

struct Module {
    mode: Mode,
    flash: Vec<u8>,
    app_updating: bool, // EEPROM app state
    fw_version: u8,
    // bootloader registers
    addr: u16,
    rd: u16,
    buf: Vec<u8>,
    result: u8,
    pages_written: usize,
    cut_after: Option<usize>, // power is cut after this many page writes
    /// Bus accesses left that go unanswered: the real bootloader can't serve I2C while it
    /// erases and writes a page (and, on the first page, the EEPROM app-state flag).
    busy: u32,
    corrupt_page: Option<usize>,
    boots: u32,
}

impl Module {
    fn new() -> Self {
        let mut flash = vec![0xFF; FLASH];
        for b in &mut flash[APP_START..APP_START + 1000] {
            *b = 0x11; // the old app
        }
        Module {
            mode: Mode::App,
            flash,
            app_updating: false,
            fw_version: 0x10,
            addr: 0,
            rd: 0,
            buf: vec![],
            result: 0,
            pages_written: 0,
            cut_after: None,
            busy: 0,
            corrupt_page: None,
            boots: 0,
        }
    }
    /// A reset: the bootloader's start-up decision (boot.c main()).
    fn reset(&mut self, requested: bool) {
        let present = self.flash[APP_START] != 0xFF || self.flash[APP_START + 1] != 0xFF;
        self.mode = if present && !self.app_updating && !requested { Mode::App } else { Mode::Boot };
        self.buf.clear();
        if self.mode == Mode::App {
            self.boots += 1;
        }
    }
    fn read(&mut self, reg: u8, out: &mut [u8]) -> bool {
        if self.busy > 0 {
            self.busy -= 1;
            return false;
        }
        match self.mode {
            Mode::Off => false,
            Mode::App => {
                for (i, o) in out.iter_mut().enumerate() {
                    *o = match reg + i as u8 {
                        0x00 => 0x7C,
                        0x01 => self.fw_version,
                        _ => 0,
                    };
                }
                true
            }
            Mode::Boot => {
                let mut r = reg;
                for o in out.iter_mut() {
                    *o = match r {
                        0x00 => 0x7D,
                        0x01 => 0x10,
                        0x06 => {
                            let v = self.flash.get(self.rd as usize).copied().unwrap_or(0xFF);
                            self.rd += 1;
                            v
                        }
                        0x07 => self.buf.len() as u8,
                        0x09 => self.result,
                        _ => 0,
                    };
                    if r != 0x06 {
                        r += 1;
                    }
                }
                true
            }
        }
    }
    fn write(&mut self, bytes: &[u8]) -> bool {
        if self.busy > 0 {
            self.busy -= 1;
            return false;
        }
        let (reg, val) = (bytes[0], bytes[1]);
        match self.mode {
            Mode::Off => false,
            Mode::App => {
                if reg == 0x1F && val == 0xB1 {
                    self.reset(true);
                }
                true
            }
            Mode::Boot => {
                match reg {
                    0x04 => {
                        self.addr = (self.addr & 0xFF) | (val as u16) << 8;
                        self.buf.clear();
                        self.rd = self.addr;
                    }
                    0x05 => {
                        self.addr = (self.addr & 0xFF00) | val as u16;
                        self.buf.clear();
                        self.rd = self.addr;
                    }
                    0x06 => {
                        if self.buf.len() < 64 {
                            self.buf.push(val);
                        }
                    }
                    0x08 => self.command(val),
                    _ => {}
                }
                true
            }
        }
    }
    fn command(&mut self, c: u8) {
        let a = self.addr as usize;
        match c {
            0x57 => {
                if a < APP_START || a >= FLASH || a % 64 != 0 {
                    self.result = 1;
                } else if self.buf.len() != 64 {
                    self.result = 2;
                } else {
                    self.app_updating = true;
                    self.flash[a..a + 64].copy_from_slice(&self.buf);
                    if self.corrupt_page == Some((a - APP_START) / 64) {
                        self.flash[a + 7] ^= 0x10;
                    }
                    self.result = 0;
                    self.buf.clear();
                    self.rd = self.addr;
                    self.pages_written += 1;
                    self.busy = if self.pages_written == 1 { 6 } else { 3 };
                    if self.cut_after == Some(self.pages_written) {
                        self.mode = Mode::Off; // power cut
                    }
                }
            }
            0x42 => {
                self.app_updating = false;
                self.reset(false);
            }
            _ => {}
        }
    }
}

static MODULE: Mutex<Option<Module>> = Mutex::new(None);
fn with<R>(f: impl FnOnce(&mut Module) -> R) -> R {
    f(MODULE.lock().unwrap().as_mut().expect("module"))
}

unsafe extern "C" fn wr(_: *mut c_void, addr: u8, w: *const u8, wn: usize, r: *mut u8, rn: usize) -> i32 {
    if addr != ADDR || wn != 1 {
        return 1;
    }
    let reg = *w;
    let out = core::slice::from_raw_parts_mut(r, rn);
    if with(|m| m.read(reg, out)) {
        0
    } else {
        1
    }
}
unsafe extern "C" fn w(_: *mut c_void, addr: u8, b: *const u8, n: usize) -> i32 {
    if addr != ADDR || n != 2 {
        return 1;
    }
    if with(|m| m.write(core::slice::from_raw_parts(b, n))) {
        0
    } else {
        1
    }
}
struct SyncOps(LmI2cOps);
unsafe impl Sync for SyncOps {}
static OPS: SyncOps = SyncOps(LmI2cOps { ctx: core::ptr::null_mut(), write_read: Some(wr), write: Some(w), cycles: None });

const ALIGN: usize = 16;
unsafe extern "C" fn h_alloc(n: usize) -> *mut c_void {
    let p = alloc_zeroed(Layout::from_size_align(n + ALIGN, ALIGN).unwrap());
    *(p as *mut usize) = n;
    p.add(ALIGN) as *mut c_void
}
unsafe extern "C" fn h_free(p: *mut c_void) {
    let base = (p as *mut u8).sub(ALIGN);
    let n = *(base as *mut usize);
    dealloc(base, Layout::from_size_align(n + ALIGN, ALIGN).unwrap());
}
unsafe extern "C" fn h_bus_ensure() -> bool {
    lm_sensor_set_ops(&OPS.0);
    true
}
static HOST: LmDrvHost = LmDrvHost {
    alloc: Some(h_alloc),
    free: Some(h_free),
    bus_ensure: Some(h_bus_ensure),
    scan: None,
    cycles: None,
    gpio_read: None,
    gpio_mode: None,
    lock: None, // one thread: no driver task here
    started: None,
    uart_write: None,
    uart_read: None,
    probe: None,
};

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

fn upload(image: &[u8]) {
    let mut off = 0;
    while off < image.len() {
        let end = (off + 4096).min(image.len());
        let mut m = pb::DriverBlob { r#offset: off as u32, r#total: image.len() as u32, ..Default::default() };
        m.r#data.extend_from_slice(&image[off..end]).unwrap();
        assert!(matches!(handle(CMsg::DriverBlob(m)), Some(SMsg::DriverState(_))));
        off = end;
    }
}

fn submit() {
    let c = ledmapper_fx_compiler::compile(DFU).expect("the updater compiles");
    let mut m = pb::SubmitDriver { r#poll_interval_ms: 5, ..Default::default() };
    m.r#fxb.extend_from_slice(&c.fxb).unwrap();
    assert!(matches!(handle(CMsg::SubmitDriver(m)), Some(SMsg::DriverState(_))));
}

fn state() -> pb::DriverState {
    match handle(CMsg::GetDriverState(pb::GetDriverState::default())) {
        Some(SMsg::DriverState(s)) => s,
        other => panic!("{other:?}"),
    }
}

fn export(s: &pb::DriverState, name: &str) -> f32 {
    s.r#exports.iter().find(|e| e.r#name.as_str() == name).map(|e| e.r#value[0]).unwrap_or(f32::NAN)
}

/// Poll until done (8) / error (9), or until `max` polls (a cut leaves it stuck).
fn run(t: &mut u64, max: usize) -> pb::DriverState {
    for _ in 0..max {
        *t += 5_000;
        unsafe { lm_drv_poll(*t) };
        let s = state();
        let ph = export(&s, "dfu_phase");
        if ph == 8.0 || ph == 9.0 {
            return s;
        }
    }
    state()
}

#[test]
fn i2c_dfu_end_to_end() {
    lm_player_init(16);
    unsafe { lm_drv_set_host(&HOST) };
    let mut t = 1_000_000u64;
    let image: Vec<u8> = (0..4859).map(|i| (i * 13 + 5) as u8).collect();
    let pages = image.len().div_ceil(64);
    let expect = |flash: &[u8]| {
        assert_eq!(&flash[APP_START..APP_START + image.len()], &image[..], "app == image");
        let tail_end = APP_START + pages * 64;
        assert!(flash[APP_START + image.len()..tail_end].iter().all(|&b| b == 0xFF), "last page padded");
        assert!(flash[..APP_START].iter().all(|&b| b == 0xFF), "the boot section untouched");
    };

    // -- a clean update: app -> bootloader -> pages -> boot -> app answers.
    *MODULE.lock().unwrap() = Some(Module::new());
    upload(&image);
    submit();
    let s = run(&mut t, 5000);
    assert_eq!(export(&s, "dfu_phase"), 8.0, "{s:?}");
    assert_eq!(export(&s, "dfu_progress"), 1.0);
    assert_eq!(export(&s, "dfu_version"), 16.0);
    with(|m| {
        expect(&m.flash);
        assert_eq!(m.pages_written, pages);
        assert_eq!(m.mode, Mode::App);
        assert!(!m.app_updating);
    });

    // -- a power cut after 20 pages: the module comes back in its bootloader (the app state
    // says incomplete), and a rerun finishes the update from there.
    let mut m = Module::new();
    m.cut_after = Some(20);
    *MODULE.lock().unwrap() = Some(m);
    submit();
    let s = run(&mut t, 400);
    assert_ne!(export(&s, "dfu_phase"), 8.0, "can't finish with the power off");
    with(|m| {
        m.cut_after = None;
        m.reset(false); // power back
        assert_eq!(m.mode, Mode::Boot, "a cut update stays in the bootloader");
    });
    submit();
    let s = run(&mut t, 5000);
    assert_eq!(export(&s, "dfu_phase"), 8.0, "{s:?}");
    with(|m| expect(&m.flash));

    // -- a page that doesn't read back as written: the update stops there (error 5) and the
    // module stays in its bootloader (the app state is still incomplete).
    let mut m = Module::new();
    m.corrupt_page = Some(3);
    *MODULE.lock().unwrap() = Some(m);
    submit();
    let s = run(&mut t, 5000);
    assert_eq!(export(&s, "dfu_phase"), 9.0);
    assert_eq!(export(&s, "dfu_error"), 5.0);
    with(|m| {
        assert_eq!(m.mode, Mode::Boot);
        assert!(m.app_updating);
    });

    // -- nothing at the address.
    let mut m = Module::new();
    m.mode = Mode::Off;
    *MODULE.lock().unwrap() = Some(m);
    submit();
    let s = run(&mut t, 200);
    assert_eq!(export(&s, "dfu_phase"), 9.0);
    assert_eq!(export(&s, "dfu_error"), 1.0);
}
