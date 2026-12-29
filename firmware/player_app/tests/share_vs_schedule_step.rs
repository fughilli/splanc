//! #1939: a member's own schedule step is no user choice. A schedule effect rule that
//! fires while a mesh share waits for its time does not drop the share: the share loads
//! at its time (as a loop step, tests/share_vs_loop_step.rs). Harness as
//! tests/schedule.rs (main.cpp's part). Own binary: the FFI state is process-global.

use std::collections::HashMap;
use std::sync::Mutex;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{lm_clock_test_set_mono_us, lm_clock_tick};
use ledmapper_player_ffi::effect_store::lm_fxs_set_store;
use ledmapper_player_ffi::sched_ffi::{
    lm_sched_boot, lm_sched_effect_slot, lm_sched_handle, lm_sched_load, lm_sched_resolve,
    lm_sched_status_line, lm_sched_tick, FILE_CAP, TICK_NEED_FILE,
};
use ledmapper_player_ffi::{
    lm_fx_stage, lm_fx_staged_apply, lm_fx_staged_take, lm_fx_user_chose_since, lm_player_handle, lm_player_init,
    lm_sched_apply,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

static FS: Mutex<Option<HashMap<String, Vec<u8>>>> = Mutex::new(None);

fn file_name(p: *const u8, n: usize) -> String {
    String::from_utf8(unsafe { std::slice::from_raw_parts(p, n) }.to_vec()).unwrap()
}

unsafe extern "C" fn fs_read(name: *const u8, nl: usize, buf: *mut u8, cap: usize) -> i32 {
    let g = FS.lock().unwrap();
    match g.as_ref().unwrap().get(&file_name(name, nl)) {
        Some(v) if !v.is_empty() => {
            let n = v.len().min(cap);
            std::ptr::copy_nonoverlapping(v.as_ptr(), buf, n);
            n as i32
        }
        _ => -1,
    }
}

unsafe extern "C" fn fs_write(
    name: *const u8,
    nl: usize,
    a: *const u8,
    al: usize,
    b: *const u8,
    bl: usize,
) -> i32 {
    let mut v = std::slice::from_raw_parts(a, al).to_vec();
    v.extend_from_slice(std::slice::from_raw_parts(b, bl));
    FS.lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .insert(file_name(name, nl), v);
    0
}

unsafe extern "C" fn fs_remove(name: *const u8, nl: usize) {
    FS.lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .remove(&file_name(name, nl));
}

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 8192>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn decode(out: &[u8]) -> Option<SMsg> {
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(out).expect("reply decodes");
    reply.r#msg
}

fn handle_frame(frame: &[u8], now_ms: i64) -> Option<SMsg> {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let mut out = vec![0u8; 4096];
    let n = unsafe {
        lm_player_handle(
            frame.as_ptr(),
            frame.len(),
            now_ms,
            now_ms,
            out.as_mut_ptr(),
            out.len(),
        )
    };
    assert!(n >= 0, "handle returned {n}");
    (n > 0).then(|| decode(&out[..n as usize])).flatten()
}

fn len_field(f: u32, b: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    let mut put = |mut n: usize| {
        while n >= 0x80 {
            v.push((n as u8) | 0x80);
            n >>= 7;
        }
        v.push(n as u8);
    };
    put(((f << 3) | 2) as usize);
    put(b.len());
    v.extend_from_slice(b);
    v
}

/// submit_effect (deck, activate, store), hand-encoded (the fxb field is capped
/// in the generated host type).
fn submit(id: &str, src: &str, store: bool) -> Option<SMsg> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]);
    if store {
        body.extend([5 << 3, 1]);
    }
    handle_frame(&len_field(21, &body), 0)
}

/// The rules file main.cpp keeps.
static RULES: Mutex<Vec<u8>> = Mutex::new(Vec::new());

/// A schedule arm, as main.cpp's schedule_message: with the file, writing back a change.
fn sched(msg: CMsg, now_ms: i64) -> pb::ScheduleState {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let frame = encode(msg);
    let file = RULES.lock().unwrap().clone();
    let mut next = vec![0u8; FILE_CAP];
    let mut nlen = 0usize;
    let mut out = vec![0u8; 2048];
    let n = unsafe {
        lm_sched_handle(
            frame.as_ptr(),
            frame.len(),
            file.as_ptr(),
            file.len(),
            next.as_mut_ptr(),
            next.len(),
            &mut nlen,
            out.as_mut_ptr(),
            out.len(),
        )
    };
    assert!(n > 0, "lm_sched_handle returned {n}");
    if nlen != usize::MAX {
        *RULES.lock().unwrap() = next[..nlen].to_vec();
    }
    match decode(&out[..n as usize]) {
        Some(SMsg::ScheduleState(s)) => s,
        other => panic!("schedule_state expected, got {other:?}"),
    }
}

fn local_rule(id: u32, minute: u32, action: pb::ScheduleRule_::Action) -> pb::ScheduleRule {
    pb::ScheduleRule {
        id,
        minute_of_day: minute,
        action: Some(action),
        ..Default::default()
    }
}

fn set_rules(rules: Vec<pb::ScheduleRule>, now_ms: i64) -> pb::ScheduleState {
    let mut m = pb::SetSchedule::default();
    for r in rules {
        m.r#rules.push(r).unwrap();
    }
    sched(CMsg::SetSchedule(m), now_ms)
}

/// main.cpp's poll_schedule: tick, then (with the mutex released in between) the
/// file and the stored effect's record. Returns the log lines.
fn poll(now_ms: i64) -> Vec<String> {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    unsafe { lm_clock_tick(core::ptr::null_mut()) };
    let bits = unsafe { lm_sched_tick(now_ms) };
    if bits & TICK_NEED_FILE != 0 {
        let file = RULES.lock().unwrap().clone();
        loop {
            let mut id = [0u8; 64];
            let k =
                unsafe { lm_sched_resolve(file.as_ptr(), file.len(), id.as_mut_ptr(), id.len()) };
            if k <= 0 {
                break;
            }
            let slot = unsafe { lm_sched_effect_slot(id.as_ptr(), k as usize) };
            assert!(slot >= 0);
            let rec = FS
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .get(&format!("fxs.{slot}"))
                .cloned()
                .unwrap();
            let (mut off, mut plen) = (0usize, 0usize);
            assert!(unsafe { lm_sched_load(rec.as_ptr(), rec.len(), &mut off, &mut plen) });
        }
    }
    lines(now_ms)
}

fn lines(now_ms: i64) -> Vec<String> {
    let mut v = Vec::new();
    loop {
        let mut b = [0u8; 160];
        let n = unsafe { lm_sched_status_line(now_ms, b.as_mut_ptr(), b.len()) };
        if n == 0 {
            return v;
        }
        v.push(String::from_utf8_lossy(&b[..n]).into_owned());
    }
}




const GREEN: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }";
const BLUE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.0, 1.0); }";

/// Wednesday 2026-11-25 06:59:00Z, ms.
const T0_MS: i64 = 1_795_589_940_000;

fn s(v: &str) -> micropb::heapless::String<64> {
    micropb::heapless::String::try_from(v).unwrap()
}

/// A share accepted here at `since_ms`, staged at `now`: lm_fx_stage's answer.
fn stage(frame: &[u8], apply_at: u32, now: i64, since_ms: i64) -> i32 {
    unsafe { lm_clock_test_set_mono_us(now * 1000) };
    let mut replaced: *const u8 = core::ptr::null();
    unsafe { lm_fx_stage(frame.as_ptr(), frame.len(), apply_at, now, since_ms * 1000, &mut replaced) }
}

/// The render task's frame at `now`: the schedule's frames, and the staged load if due
/// (lm_fx_staged_apply's bits; 0 none).
fn frame(now: i64) -> u32 {
    unsafe { lm_clock_test_set_mono_us(now * 1000) };
    if unsafe { lm_sched_apply(now) } & 8 == 0 {
        return 0;
    }
    unsafe { lm_fx_staged_apply() }
}

#[test]
fn a_schedule_step_during_a_shares_wait_is_no_user_choice() {
    use pb::ScheduleRule_::Action as A;
    *FS.lock().unwrap() = Some(HashMap::new());
    lm_player_init(16);
    unsafe { lm_fxs_set_store(Some(fs_read), Some(fs_write), Some(fs_remove)) };
    assert!(matches!(submit("day", GREEN, false), Some(SMsg::ResultReady(_))));
    assert!(matches!(submit("night", BLUE, true), Some(SMsg::ResultReady(_))));
    assert_eq!(unsafe { lm_sched_boot(core::ptr::null(), 0, core::ptr::null(), 0) }, 0);
    // The wall clock (06:59:00 at device ms 1000) and the mesh's time base.
    let mut wc = pb::SetWallClock { unix_ms: T0_MS, err_ms: 5, r#pushed_by: pb::WallClockPusher::App, ..Default::default() };
    wc.set_at_device_ms(1000);
    handle_frame(&encode(CMsg::SetWallClock(wc)), 1000);
    handle_frame(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 10_000, ..Default::default() })), 10_000);
    // "night" at 07:00 (device ms 61000), onto the hidden deck with a 1 s glide.
    let st = sched(
        CMsg::SetSchedule({
            let mut m = pb::SetSchedule::default();
            m.r#rules.push(local_rule(2, 420, A::Effect(pb::ScheduleEffect { effect_id: s("night"), crossfade_ms: 1000 }))).unwrap();
            m
        }),
        1000,
    );
    assert_eq!(st.r#result, pb::ScheduleResult::Ok);

    // Share A accepted at 59_900, staged at 60_000 for device 62_000 (mesh 52_000).
    let a = {
        let fxb = ledmapper_fx_compiler::compile("void update() {}\nvec3 shade(Led led) { return vec3(0.3); }").unwrap().fxb;
        let mut body = len_field(1, b"a");
        body.extend(len_field(2, &fxb));
        body.extend([3 << 3, 1]);
        len_field(21, &body)
    };
    assert_eq!(stage(&a, 52_000, 60_000, 59_900), 1);
    // The rule fires inside A's wait: loaded, glided to; no user choice.
    let mut fired = Vec::new();
    for now in (60_100..=61_900).step_by(100) {
        fired.extend(poll(now));
        assert_eq!(frame(now) & 4, 0, "A waits for its time");
    }
    assert!(fired.iter().any(|l| l.contains("fire id=2")), "the rule fired: {fired:?}");
    assert!(!unsafe { lm_fx_user_chose_since(0, 59_900_000) || lm_fx_user_chose_since(1, 59_900_000) });
    // A loads at its time.
    assert_eq!(frame(62_000) & 4, 4, "A loads at its time");
    let (mut f, mut n, mut d) = (core::ptr::null(), 0usize, 0u32);
    assert_eq!(unsafe { lm_fx_staged_take(&mut f, &mut n, &mut d) }, 1, "loaded, not superseded");
    assert_eq!(f, a.as_ptr());
}
