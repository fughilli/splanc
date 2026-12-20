//! The UPDI flasher driver (firmware/sensor/drivers/updi_flash.fx) end to end through
//! the C ABI: driver_blob uploads an image, submit_driver loads the flasher, and
//! lm_drv_poll runs it against a simulated tinyAVR UPDI target behind the host's
//! UART hooks (uart_write / uart_read). The simulated flash must end up equal to the
//! image, the chip must be left reset with UPDI disabled, and the driver's exports
//! must report done. Also: a locked chip (unlocked by the erase key), a wrong
//! signature, a target that never answers, and the blob protocol's refusals.
//!
//! The simulator follows the UPDI instruction set as pymcuprog's SerialUPDI drives it
//! (ATtiny1616 datasheet §33; pymcuprog serialupdi/link.py, nvmp0.py).

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{lm_drv_poll, lm_drv_set_host, lm_player_handle, lm_player_init, LmDrvHost};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;
use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::collections::VecDeque;
use std::sync::Mutex;

const FLASHER: &str = include_str!("../../sensor/drivers/updi_flash.fx");

const FLASH_BASE: usize = 0x8000;
const FLASH_SIZE: usize = 16 * 1024;
const PAGE: usize = 64;

/// What the simulated chip's UPDI parser expects next.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Rx {
    Sync,
    Opcode,
    StcsValue(u8),
    Key(usize),
    Addr { op: u8, lo: Option<u8> },
    StsData(u16),
    Repeat,
    StPtrData,
}

struct Target {
    present: bool,
    locked: bool,
    sig: [u8; 3],
    flash: Vec<u8>,
    page_buf: [u8; PAGE],
    page_addr: Option<usize>,
    rx: Rx,
    out: VecDeque<u8>,
    key: [u8; 8],
    key_status: u8,
    nvmprog: bool,
    in_reset: bool,
    ctrlb: u8,
    ptr: usize,
    rpt: usize,
    resets_released: u32,
    erased: u32,
    pages_written: u32,
    uart_open: bool,
    breaks: u32,
    /// SYS_STATUS reads left that still show LOCKSTATUS (and no NVMPROG) after a reset
    /// release: real tinyAVRs read as locked for a moment while they leave reset.
    settle: u32,
    settle_reads: u32,
    /// The fuses (0x1280..0x128A) and NVMCTRL's ADDR / DATA, for WFU (fuse write).
    fuses: [u8; 11],
    nvm_addr: u16,
    nvm_data: u8,
    fuse_writes: Vec<(u16, u8)>,
}

impl Target {
    fn new() -> Self {
        Target {
            present: true,
            locked: false,
            sig: [0x1E, 0x94, 0x21],
            flash: vec![0x5A; FLASH_SIZE], // old firmware
            page_buf: [0xFF; PAGE],
            page_addr: None,
            rx: Rx::Sync,
            out: VecDeque::new(),
            key: [0; 8],
            key_status: 0,
            nvmprog: false,
            in_reset: false,
            ctrlb: 0,
            ptr: 0,
            rpt: 1,
            resets_released: 0,
            erased: 0,
            pages_written: 0,
            uart_open: false,
            breaks: 0,
            settle: 0,
            settle_reads: 6,
            fuses: [0; 11],
            nvm_addr: 0,
            nvm_data: 0,
            fuse_writes: vec![],
        }
    }

    fn ack(&mut self) {
        self.out.push_back(0x40);
    }

    fn mem_ok(&self) -> bool {
        self.nvmprog && !self.locked
    }

    fn read(&self, a: usize) -> u8 {
        match a {
            0x1002 => 0, // NVMCTRL.STATUS: ready, no error
            0x1100..=0x1102 => self.sig[a - 0x1100],
            0x1280..=0x128A => self.fuses[a - 0x1280],
            _ if (FLASH_BASE..FLASH_BASE + FLASH_SIZE).contains(&a) => self.flash[a - FLASH_BASE],
            _ => 0,
        }
    }

    fn write(&mut self, a: usize, v: u8) {
        match a {
            0x1006 => self.nvm_data = v,
            0x1008 => self.nvm_addr = (self.nvm_addr & 0xFF00) | v as u16,
            0x1009 => self.nvm_addr = (self.nvm_addr & 0x00FF) | (v as u16) << 8,
            _ => {}
        }
        if a == 0x1000 {
            match v {
                0x07 => {
                    // WFU: write fuse NVMCTRL.ADDR with NVMCTRL.DATA
                    self.fuse_writes.push((self.nvm_addr, self.nvm_data));
                    if (0x1280..=0x128A).contains(&self.nvm_addr) {
                        self.fuses[(self.nvm_addr - 0x1280) as usize] = self.nvm_data;
                    }
                }
                0x04 => self.page_buf = [0xFF; PAGE], // PBC
                0x05 => {
                    // CHER
                    self.flash.iter_mut().for_each(|b| *b = 0xFF);
                    self.erased += 1;
                }
                0x01 => {
                    // WP: program (AND) the buffered page
                    if let Some(p) = self.page_addr.take() {
                        for (i, b) in self.page_buf.iter().enumerate() {
                            self.flash[p + i] &= *b;
                        }
                        self.pages_written += 1;
                    }
                }
                _ => {}
            }
        } else if (FLASH_BASE..FLASH_BASE + FLASH_SIZE).contains(&a) {
            let off = a - FLASH_BASE;
            self.page_buf[off % PAGE] = v;
            self.page_addr = Some(off - off % PAGE);
        }
    }

    fn release_reset(&mut self) {
        self.resets_released += 1;
        self.settle = self.settle_reads;
        if self.key_status & 0x08 != 0 {
            // chip-erase key: erase everything, unlock
            self.flash.iter_mut().for_each(|b| *b = 0xFF);
            self.locked = false;
            self.erased += 1;
            self.key_status &= !0x08;
        }
        if self.key_status & 0x10 != 0 {
            self.nvmprog = true;
        }
    }

    /// One byte from the host (after the host's own echo).
    fn byte(&mut self, b: u8) {
        if !self.present || self.ctrlb & 0x04 != 0 {
            return;
        }
        self.rx = match self.rx {
            Rx::Sync => {
                if b == 0x55 {
                    Rx::Opcode
                } else {
                    Rx::Sync
                }
            }
            Rx::Opcode => match b {
                0x80..=0x8F => {
                    let v = match b & 0x0F {
                        0x00 => 0x30, // STATUSA: UPDI rev 3
                        0x07 => self.key_status,
                        0x0B => {
                            if self.settle > 0 {
                                self.settle -= 1;
                                0x01
                            } else {
                                (self.locked as u8) | if self.nvmprog { 0x08 } else { 0 }
                            }
                        }
                        _ => 0,
                    };
                    self.out.push_back(v);
                    Rx::Sync
                }
                0xC0..=0xCF => Rx::StcsValue(b & 0x0F),
                0xE0 => Rx::Key(0),
                0x04 | 0x44 | 0x69 => Rx::Addr { op: b, lo: None },
                0xA0 => Rx::Repeat,
                0x64 => Rx::StPtrData,
                0x24 => {
                    for _ in 0..self.rpt {
                        let v = if self.mem_ok() { self.read(self.ptr) } else { 0 };
                        self.out.push_back(v);
                        self.ptr += 1;
                    }
                    self.rpt = 1;
                    Rx::Sync
                }
                _ => panic!("unexpected UPDI opcode {b:#04x}"),
            },
            Rx::StcsValue(a) => {
                match a {
                    0x03 => self.ctrlb = b,
                    0x08 => {
                        if b == 0x59 {
                            self.in_reset = true;
                        } else if self.in_reset {
                            self.in_reset = false;
                            self.release_reset();
                        }
                    }
                    _ => {}
                }
                Rx::Sync
            }
            Rx::Key(i) => {
                self.key[i] = b;
                if i == 7 {
                    let mut k = self.key;
                    k.reverse();
                    match &k {
                        b"NVMProg " => self.key_status |= 0x10,
                        b"NVMErase" => self.key_status |= 0x08,
                        _ => {}
                    }
                    Rx::Sync
                } else {
                    Rx::Key(i + 1)
                }
            }
            Rx::Addr { op, lo: None } => Rx::Addr { op, lo: Some(b) },
            Rx::Addr { op, lo: Some(lo) } => {
                let a = lo as usize | (b as usize) << 8;
                match op {
                    0x04 => {
                        let v = if self.mem_ok() || a == 0x1002 && self.nvmprog { self.read(a) } else { 0 };
                        self.out.push_back(v);
                        Rx::Sync
                    }
                    0x44 => {
                        self.ack();
                        Rx::StsData(a as u16)
                    }
                    _ => {
                        self.ptr = a;
                        self.ack();
                        Rx::Sync
                    }
                }
            }
            Rx::StsData(a) => {
                if self.mem_ok() {
                    self.write(a as usize, b);
                }
                self.ack();
                Rx::Sync
            }
            Rx::Repeat => {
                self.rpt = b as usize + 1;
                Rx::Sync
            }
            Rx::StPtrData => {
                if self.mem_ok() {
                    self.write(self.ptr, b);
                }
                self.ptr += 1;
                self.ack();
                self.rpt -= 1;
                if self.rpt == 0 {
                    self.rpt = 1;
                    Rx::Sync
                } else {
                    Rx::StPtrData
                }
            }
        };
    }
}

static TARGET: Mutex<Option<Target>> = Mutex::new(None);

fn with<R>(f: impl FnOnce(&mut Target) -> R) -> R {
    f(TARGET.lock().unwrap().as_mut().expect("target"))
}

unsafe extern "C" fn uart_write(reg: u8, val: u8) -> bool {
    with(|t| match reg {
        1 => {
            if !t.uart_open {
                return false;
            }
            t.byte(val);
            true // the echo always matches on a healthy wire
        }
        2 => {
            t.breaks += val as u32;
            t.rx = Rx::Sync;
            t.out.clear();
            t.uart_open
        }
        3 => {
            t.uart_open = val != 0;
            true
        }
        4 | 5 => val == 22,
        6 => true,
        _ => false,
    })
}

unsafe extern "C" fn uart_read(reg: u8) -> i32 {
    with(|t| match reg {
        1 => t.out.pop_front().map(|b| b as i32).unwrap_or(-1),
        2 => t.out.len() as i32,
        _ => -1,
    })
}

const ALIGN: usize = 16;
unsafe extern "C" fn h_alloc(n: usize) -> *mut core::ffi::c_void {
    let p = alloc_zeroed(Layout::from_size_align(n + ALIGN, ALIGN).unwrap());
    *(p as *mut usize) = n;
    p.add(ALIGN) as *mut core::ffi::c_void
}
unsafe extern "C" fn h_free(p: *mut core::ffi::c_void) {
    let base = (p as *mut u8).sub(ALIGN);
    let n = *(base as *mut usize);
    dealloc(base, Layout::from_size_align(n + ALIGN, ALIGN).unwrap());
}
unsafe extern "C" fn h_bus_ensure() -> bool {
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
    uart_write: Some(uart_write),
    uart_read: Some(uart_read),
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

fn blob_chunk(offset: u32, data: &[u8], total: u32) -> Result<pb::DriverState, String> {
    let mut m = pb::DriverBlob { r#offset: offset, r#total: total, ..Default::default() };
    m.r#data.extend_from_slice(data).unwrap();
    match handle(CMsg::DriverBlob(m)) {
        Some(SMsg::DriverState(s)) => Ok(s),
        Some(SMsg::Error(e)) => Err(format!("{}", e.r#code)),
        other => panic!("driver_blob -> {other:?}"),
    }
}

fn upload(image: &[u8]) {
    let mut off = 0;
    while off < image.len() || off == 0 {
        let end = (off + 4096).min(image.len());
        let s = blob_chunk(off as u32, &image[off..end], image.len() as u32).expect("chunk accepted");
        assert_eq!(s.r#blob_bytes as usize, image.len());
        assert_eq!(s.r#blob_received as usize, end);
        off = end;
        if image.is_empty() {
            break;
        }
    }
}

fn submit(src: &str) {
    let c = ledmapper_fx_compiler::compile(src).expect("the flasher compiles");
    let mut m = pb::SubmitDriver { r#poll_interval_ms: 5, ..Default::default() };
    m.r#fxb.extend_from_slice(&c.fxb).unwrap();
    match handle(CMsg::SubmitDriver(m)) {
        Some(SMsg::DriverState(_)) => {}
        other => panic!("submit_driver -> {other:?}"),
    }
}

fn export(s: &pb::DriverState, name: &str) -> f32 {
    s.r#exports.iter().find(|e| e.r#name.as_str() == name).map(|e| e.r#value[0]).unwrap_or(f32::NAN)
}

fn state() -> pb::DriverState {
    match handle(CMsg::GetDriverState(pb::GetDriverState::default())) {
        Some(SMsg::DriverState(s)) => s,
        other => panic!("{other:?}"),
    }
}

/// Poll until the flasher reports done (8) or error (9); returns the final state.
fn run(t0: &mut u64) -> pb::DriverState {
    for _ in 0..30000 {
        *t0 += 5_000;
        unsafe { lm_drv_poll(*t0) };
        let s = state();
        let ph = export(&s, "updi_phase");
        if ph == 8.0 || ph == 9.0 {
            // One more poll: the error path releases the chip on the poll after.
            *t0 += 5_000;
            unsafe { lm_drv_poll(*t0) };
            return state();
        }
    }
    panic!("the flasher never finished: {:?}", state());
}

fn image(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i * 7 + 3) as u8).collect()
}

/// One process-global player: the cases run in order.
#[test]
fn updi_flasher_end_to_end() {
    lm_player_init(16);
    unsafe { lm_drv_set_host(&HOST) };
    let mut t = 1_000_000u64;

    // -- the blob protocol's refusals.
    assert_eq!(blob_chunk(0, &[], 16 * 1024 + 1).unwrap_err(), "blob_too_large");
    assert!(blob_chunk(0, &[1, 2, 3], 8).is_ok());
    assert_eq!(blob_chunk(5, &[4], 8).unwrap_err(), "blob_offset"); // a gap
    assert_eq!(blob_chunk(3, &[0; 6], 8).unwrap_err(), "blob_offset"); // past total
    let s = blob_chunk(0, &[], 0).unwrap(); // frees it
    assert_eq!(s.r#blob_bytes, 0);

    // -- a clean flash of a 2,345-byte image (37 pages, the last one partial).
    *TARGET.lock().unwrap() = Some(Target::new());
    let img = image(2345);
    upload(&img);
    submit(FLASHER);
    let s = run(&mut t);
    assert_eq!(export(&s, "updi_phase"), 8.0, "{s:?}");
    assert_eq!(export(&s, "updi_error"), 0.0);
    assert_eq!(export(&s, "updi_progress"), 1.0);
    assert_eq!(export(&s, "updi_signature"), 0x1E9421 as f32);
    with(|t| {
        assert_eq!(&t.flash[..img.len()], &img[..], "flash == image");
        assert!(t.flash[img.len()..].iter().all(|&b| b == 0xFF), "the rest erased");
        assert_eq!(t.erased, 1);
        assert_eq!(t.pages_written, 37);
        assert_eq!(t.breaks, 2, "a double BREAK");
        assert!(t.ctrlb & 0x04 != 0, "UPDI disabled at the end");
        assert!(!t.uart_open, "UART closed");
        assert!(t.resets_released >= 2, "reset into prog mode and out of it");
    });

    // -- a locked chip: the erase key unlocks it, then it flashes as usual.
    let mut tg = Target::new();
    tg.locked = true;
    *TARGET.lock().unwrap() = Some(tg);
    submit(FLASHER); // the blob from above is still there
    let s = run(&mut t);
    assert_eq!(export(&s, "updi_phase"), 8.0, "{s:?}");
    with(|t| {
        assert!(!t.locked);
        assert_eq!(&t.flash[..img.len()], &img[..]);
    });

    // -- the wrong chip: no erase, no write.
    let mut tg = Target::new();
    tg.sig = [0x1E, 0x93, 0x22]; // an ATtiny816
    *TARGET.lock().unwrap() = Some(tg);
    submit(FLASHER);
    let s = run(&mut t);
    assert_eq!(export(&s, "updi_phase"), 9.0);
    assert_eq!(export(&s, "updi_error"), 4.0);
    with(|t| {
        assert_eq!(t.erased, 0);
        assert!(t.flash.iter().all(|&b| b == 0x5A), "untouched");
        assert!(!t.uart_open, "released after the error");
    });

    // -- nothing on the pin.
    let mut tg = Target::new();
    tg.present = false;
    *TARGET.lock().unwrap() = Some(tg);
    submit(FLASHER);
    let s = run(&mut t);
    assert_eq!(export(&s, "updi_phase"), 9.0);
    assert_eq!(export(&s, "updi_error"), 1.0);

    // -- an image with a bootloader: cfg_bootend() sets FUSE.BOOTEND, and that is the only
    // fuse written (never SYSCFG0, which keeps the UPDI pin).
    *TARGET.lock().unwrap() = Some(Target::new());
    let with_boot = FLASHER.replace("int cfg_bootend() { return 0; }", "int cfg_bootend() { return 4; }");
    assert_ne!(with_boot, FLASHER, "the flasher has a cfg_bootend setting");
    submit(&with_boot);
    let s = run(&mut t);
    assert_eq!(export(&s, "updi_phase"), 8.0, "{s:?}");
    with(|t| {
        assert_eq!(t.fuse_writes, vec![(0x1288, 4)], "BOOTEND only");
        assert_eq!(t.fuses[8], 4);
        assert_eq!(&t.flash[..img.len()], &img[..]);
    });

    // -- the full 16 KB image (256 pages: blob_seek's whole range).
    *TARGET.lock().unwrap() = Some(Target::new());
    let img = image(16 * 1024);
    upload(&img);
    submit(FLASHER);
    let s = run(&mut t);
    assert_eq!(export(&s, "updi_phase"), 8.0, "{s:?}");
    with(|t| assert_eq!(t.flash, img));
}
