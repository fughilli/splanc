//! A stored sensor driver the lamp has no memory for (#2011): the start goes on, the reply says
//! no_memory (fs_replay makes it an entry in the device's event list), and nothing stays
//! allocated, also when only the driver's task finds no room. Own binary: the FFI state is
//! process-global.

use std::alloc::{alloc_zeroed, dealloc, Layout};
use std::ffi::c_void;
use std::sync::atomic::{AtomicI32, Ordering};

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{lm_drv_poll, lm_drv_set_host, lm_player_handle, lm_player_init, lm_player_replay, LmDrvHost};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

const TOUCH: &str = include_str!("../../sensor/drivers/ttp223_touch.fx");
const ALIGN: usize = 16;
/// Heap the driver holds, the allocation that is refused (1 = the next; 0 = none), and whether
/// the driver's task finds room.
static LIVE: AtomicI32 = AtomicI32::new(0);
static REFUSE: AtomicI32 = AtomicI32::new(0);
static TASK_FITS: AtomicI32 = AtomicI32::new(1);

unsafe extern "C" fn h_alloc(n: usize) -> *mut c_void {
    if REFUSE.load(Ordering::SeqCst) > 0 && REFUSE.fetch_sub(1, Ordering::SeqCst) == 1 {
        return core::ptr::null_mut();
    }
    LIVE.fetch_add(n as i32, Ordering::SeqCst);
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
    true
}
unsafe extern "C" fn h_started() -> bool {
    TASK_FITS.load(Ordering::SeqCst) != 0
}

static HOST: LmDrvHost = LmDrvHost {
    alloc: Some(h_alloc),
    free: Some(h_free),
    bus_ensure: Some(h_bus_ensure),
    scan: None,
    cycles: None,
    gpio_read: None,
    gpio_mode: None,
    lock: None,
    started: Some(h_started),
    uart_write: None,
    uart_read: None,
    probe: None,
};

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 8192>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

type Call = unsafe extern "C" fn(*const u8, usize, i64, *mut u8, usize) -> i32;
unsafe extern "C" fn live(f: *const u8, n: usize, now: i64, out: *mut u8, cap: usize) -> i32 {
    lm_player_handle(f, n, now, now, out, cap)
}

fn send(call: Call, frame: &[u8]) -> SMsg {
    let mut out = vec![0u8; 8192];
    let n = unsafe { call(frame.as_ptr(), frame.len(), 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "answered {n}");
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    reply.r#msg.expect("reply has an arm")
}

fn running() -> bool {
    match send(live, &encode(CMsg::GetDriverState(pb::GetDriverState::default()))) {
        SMsg::DriverState(s) => s.r#running,
        o => panic!("{o:?}"),
    }
}

#[test]
fn a_driver_without_memory_is_refused_and_a_later_try_runs() {
    lm_player_init(60);
    unsafe { lm_drv_set_host(&HOST) };
    let mut m = pb::SubmitDriver::default();
    m.set_name("ttp223".parse().unwrap());
    m.set_fxb(micropb::heapless::Vec::from_slice(&ledmapper_fx_compiler::compile(TOUCH).unwrap().fxb).unwrap());
    let stored = encode(CMsg::SubmitDriver(m)); // what driver.pb holds

    // At the start (the replay) and in the app's setup (live): refused in each way.
    for call in [lm_player_replay as Call, live] {
        for (refuse, task, what) in [(1, 1, "its program"), (2, 1, "its VM"), (0, 0, "its task")] {
            REFUSE.store(refuse, Ordering::SeqCst);
            TASK_FITS.store(task, Ordering::SeqCst);
            match send(call, &stored) {
                SMsg::Error(e) => assert_eq!(e.r#code.as_str(), "no_memory", "no room for {what}"),
                o => panic!("no room for {what}, and the lamp said: {o:?}"),
            }
            assert!(!running(), "no room for {what}: not running");
            assert_eq!(unsafe { lm_drv_poll(1_000_000) }, u32::MAX, "no room for {what}: nothing to poll");
            assert_eq!(LIVE.load(Ordering::SeqCst), 0, "no room for {what}: all given back");
        }
        // Room again: the same stored frame runs.
        REFUSE.store(0, Ordering::SeqCst);
        TASK_FITS.store(1, Ordering::SeqCst);
        assert!(matches!(send(call, &stored), SMsg::DriverState(s) if s.r#running));
        assert!(running());
        let _ = send(live, &encode(CMsg::RemoveDriver(pb::RemoveDriver::default())));
        assert_eq!(LIVE.load(Ordering::SeqCst), 0);
    }
}
