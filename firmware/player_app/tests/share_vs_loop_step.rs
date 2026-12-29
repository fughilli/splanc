//! #1946: a loop runs, the user shares effect A to the group, and the loop's next step loads
//! within A's wait; A switches in at its time. A group change is a manual change: at its switch
//! (not on arrival) it pauses the run, as the same change on a lamp alone does. Before, a staged
//! share neither paused nor ended the run, and the loop's next step replaced it. The loop harness
//! is tests/loop.rs's (main.cpp's part played here). Own binary (FFI globals).

use std::collections::HashMap;
use std::sync::Mutex;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{lm_clock_test_set_mono_us, lm_clock_tick};
use ledmapper_player_ffi::effect_store::lm_fxs_set_store;
use ledmapper_player_ffi::loop_ffi::{
    lm_loop_file_for, lm_loop_file_slot, lm_loop_finish, lm_loop_handle, lm_loop_load, lm_loop_resolve, lm_loop_run_record,
    lm_loop_start, lm_loop_status_line, lm_loop_test_reset, lm_loop_tick, RECORD_LEN, SLOT_TMP, TICK_NEED_FILE,
    TICK_RECORD,
};
use ledmapper_player_ffi::sched_ffi::lm_sched_effect_slot;
use ledmapper_player_ffi::{
    lm_fx_stage, lm_fx_staged_apply, lm_fx_staged_take, lm_fx_user_chose_since, lm_player_handle, lm_player_init,
    lm_sched_apply,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

static FS: Mutex<Option<HashMap<String, Vec<u8>>>> = Mutex::new(None);
/// main.cpp's loop files by slot (SLOT_TMP = loop.tmp) and the run record.
static LOOPS: Mutex<Option<HashMap<i32, Vec<u8>>>> = Mutex::new(None);
static RECORD: Mutex<Option<Vec<u8>>> = Mutex::new(None);
static RECORD_WRITES: Mutex<u32> = Mutex::new(0);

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

unsafe extern "C" fn fs_write(name: *const u8, nl: usize, a: *const u8, al: usize, b: *const u8, bl: usize) -> i32 {
    let mut v = std::slice::from_raw_parts(a, al).to_vec();
    v.extend_from_slice(std::slice::from_raw_parts(b, bl));
    FS.lock().unwrap().as_mut().unwrap().insert(file_name(name, nl), v);
    0
}

unsafe extern "C" fn fs_remove(name: *const u8, nl: usize) {
    FS.lock().unwrap().as_mut().unwrap().remove(&file_name(name, nl));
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
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), now_ms, now_ms, out.as_mut_ptr(), out.len()) };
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

/// submit_effect{id, fxb, activate?, store}, hand-encoded (the fxb is capped in the host type).
fn store(id: &str, src: &str, activate: bool) {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    if activate {
        body.extend([3 << 3, 1]);
    }
    body.extend([5 << 3, 1]);
    assert!(matches!(handle_frame(&len_field(21, &body), 0), Some(SMsg::ResultReady(_))));
}

fn loop_file(slot: i32) -> Vec<u8> {
    if slot < 0 {
        return Vec::new();
    }
    LOOPS.lock().unwrap().as_ref().unwrap().get(&slot).cloned().unwrap_or_default()
}

/// A loop arm, as main.cpp's loop_message: the file it names, the change written back.
fn arm(msg: CMsg, now_ms: i64) -> pb::LoopState {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let frame = encode(msg);
    let slot = unsafe { lm_loop_file_for(frame.as_ptr(), frame.len()) };
    let file = loop_file(slot);
    let mut next = vec![0u8; 4096];
    let (mut nlen, mut wslot, mut rm) = (0usize, 0i32, 0u32);
    let mut out = vec![0u8; 4096];
    let n = unsafe {
        lm_loop_handle(
            frame.as_ptr(),
            frame.len(),
            file.as_ptr(),
            file.len(),
            next.as_mut_ptr(),
            next.len(),
            &mut nlen,
            &mut wslot,
            &mut rm,
            now_ms,
            out.as_mut_ptr(),
            out.len(),
        )
    };
    assert!(n > 0, "lm_loop_handle returned {n}");
    let mut g = LOOPS.lock().unwrap();
    let files = g.as_mut().unwrap();
    if nlen != usize::MAX && wslot >= 0 {
        files.insert(wslot, next[..nlen].to_vec());
    }
    for i in 0..=SLOT_TMP {
        if rm & (1 << i) != 0 {
            files.remove(&i);
        }
    }
    drop(g);
    match decode(&out[..n as usize]) {
        Some(SMsg::LoopState(s)) => s,
        other => panic!("loop_state expected, got {other:?}"),
    }
}

fn entry(id: &str, s: u32, fade: u32) -> pb::LoopEntry {
    pb::LoopEntry {
        effect_id: micropb::heapless::String::try_from(id).unwrap(),
        duration_s: s,
        crossfade_ms: fade,
        ..Default::default()
    }
}

fn a_loop(id: u32, name: &str, entries: &[pb::LoopEntry]) -> pb::Loop {
    let mut l = pb::Loop {
        id,
        name: micropb::heapless::String::try_from(name).unwrap(),
        crossfade_ms: 1000,
        ..Default::default()
    };
    for e in entries {
        l.entries.push(e.clone()).unwrap();
    }
    l
}

fn set_loop(l: pb::Loop, more: bool, offset: u32, now_ms: i64) -> pb::LoopState {
    let mut m = pb::SetLoop { more, entry_offset: offset, ..Default::default() };
    m.set_loop(l);
    arm(CMsg::SetLoop(m), now_ms)
}

fn control(action: pb::LoopAction, loop_id: u32, anchor_ms: Option<i64>, now_ms: i64) -> pb::LoopState {
    let mut m = pb::LoopControl { action, loop_id, ..Default::default() };
    if let Some(a) = anchor_ms {
        m.set_anchor_unix_ms(a);
    }
    arm(CMsg::LoopControl(m), now_ms)
}

/// main.cpp's poll_loop: tick, then (mutex released in between) the loop file, the
/// entry's stored-effect record, the keypoint; the run record. Returns the log lines.
fn poll(now_ms: i64) -> Vec<String> {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    unsafe { lm_clock_tick(core::ptr::null_mut()) };
    let bits = unsafe { lm_loop_tick(now_ms, true, true) };
    if bits & TICK_NEED_FILE != 0 {
        let file = loop_file(unsafe { lm_loop_file_slot() });
        unsafe { lm_loop_start(file.as_ptr(), file.len(), now_ms) };
        let mut id = [0u8; 64];
        let k = unsafe { lm_loop_resolve(file.as_ptr(), file.len(), id.as_mut_ptr(), id.len()) };
        if k > 0 {
            let slot = unsafe { lm_sched_effect_slot(id.as_ptr(), k as usize) };
            let rec = FS.lock().unwrap().as_ref().unwrap().get(&format!("fxs.{slot}")).cloned().unwrap();
            let mut kp = [0u8; 96];
            let kn = unsafe { lm_loop_load(rec.as_ptr(), rec.len(), file.as_ptr(), file.len(), kp.as_mut_ptr(), kp.len()) };
            assert!(kn >= 0, "the record loads");
            unsafe { lm_loop_finish(file.as_ptr(), file.len(), kp.as_ptr(), kn as usize) };
        }
    }
    record_step(bits);
    lines()
}

fn record_step(bits: u32) {
    if bits & TICK_RECORD == 0 {
        return;
    }
    let mut rec = [0u8; RECORD_LEN];
    let n = unsafe { lm_loop_run_record(rec.as_mut_ptr()) };
    *RECORD.lock().unwrap() = (n > 0).then(|| rec.to_vec());
    *RECORD_WRITES.lock().unwrap() += 1;
}

fn lines() -> Vec<String> {
    let mut v = Vec::new();
    loop {
        let mut b = [0u8; 160];
        let n = unsafe { lm_loop_status_line(b.as_mut_ptr(), b.len()) };
        if n == 0 {
            return v;
        }
        v.push(String::from_utf8_lossy(&b[..n]).into_owned());
    }
}

/// The render task's frame start at device ms `now_ms`.
fn frame(now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    unsafe { lm_sched_apply(now_ms) };
}

/// Frames on an 8 ms grid over [from, to), polling the loop every 256 ms; the log lines.
fn run(from: i64, to: i64) -> Vec<String> {
    let mut log = Vec::new();
    let mut t = (from + 7) / 8 * 8;
    while t < to {
        if t % 256 == 0 {
            log.extend(poll(t));
        }
        frame(t);
        t += 8;
    }
    log.extend(poll(to));
    log
}

const RED: &str = "void update() {}\nvec3 shade(Led led) { return vec3(1.0, 0.0, 0.0); }";
const GREEN: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }";
const BLUE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.0, 1.0); }";

/// UTC ms at device ms 1000 (Wednesday 2026-11-25 07:00:00Z).
const T0_MS: i64 = 1_795_590_000_000;

/// submit_effect{id, fxb, activate} (a share's frame, deck A).
fn share_frame(id: &str, src: &str) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]);
    len_field(21, &body)
}

#[test]
fn a_group_share_pauses_a_running_loop_at_its_switch() {
    *FS.lock().unwrap() = Some(HashMap::new());
    *LOOPS.lock().unwrap() = Some(HashMap::new());
    lm_player_init(16);
    unsafe { lm_loop_test_reset() };
    unsafe { lm_fxs_set_store(Some(fs_read), Some(fs_write), Some(fs_remove)) };
    store("red", RED, true);
    store("green", GREEN, false);
    store("blue", BLUE, false);
    handle_frame(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 0, ..Default::default() })), 900);
    let mut wc = pb::SetWallClock { unix_ms: T0_MS, err_ms: 5, r#pushed_by: pb::WallClockPusher::App, ..Default::default() };
    wc.set_at_device_ms(1000);
    handle_frame(&encode(CMsg::SetWallClock(wc)), 1000);
    set_loop(a_loop(1, "evening", &[entry("red", 20, 0), entry("green", 20, 2000), entry("blue", 20, 0)]), false, 0, 1000);
    control(pb::LoopAction::Play, 1, Some(T0_MS), 1000);
    run(1000, 18_000);

    // The user shares A at 18_000 (accepted here then), due at 20_500; the loop's next step
    // stages green onto deck A at ~19 s, inside A's wait.
    let a = share_frame("a", "void update() {}\nvec3 shade(Led led) { return vec3(0.5); }\n");
    let mut replaced: *const u8 = core::ptr::null();
    unsafe { lm_clock_test_set_mono_us(18_000_000) };
    assert_eq!(unsafe { lm_fx_stage(a.as_ptr(), a.len(), 20_500, 18_000, 18_000_000, &mut replaced) }, 1);
    let mut log = Vec::new();
    let mut t = 18_000;
    let mut loaded = false;
    while t < 21_000 {
        if t % 256 == 0 {
            log.extend(poll(t));
        }
        unsafe { lm_clock_test_set_mono_us(t * 1000) };
        if unsafe { lm_sched_apply(t) } & 8 != 0 {
            loaded |= unsafe { lm_fx_staged_apply() } & 4 != 0;
            if loaded {
                assert!(!log.iter().any(|l| l.starts_with("[loop] pause")), "nothing paused before the switch: {log:?}");
            }
        }
        t += 8;
    }
    assert!(log.iter().any(|l| l.starts_with("[loop] stage id=1 idx=1")), "the loop stepped in A's wait: {log:?}");
    assert!(!unsafe { lm_fx_user_chose_since(0, 18_000_000) }, "a loop step is no user choice");
    assert!(loaded, "A switched in at its time");
    let (mut f, mut n, mut d) = (core::ptr::null(), 0usize, 0u32);
    assert_eq!(unsafe { lm_fx_staged_take(&mut f, &mut n, &mut d) }, 1, "loaded, not superseded");

    // The share is a group change: a manual change, so it paused the run at its switch, as
    // the same change on this lamp alone would (D-713: back after 15 min). The +40 s
    // boundary passes without a step.
    log.extend(poll(21_000));
    assert!(log.iter().any(|l| l == "[loop] pause id=1 why=1"), "the share paused the loop: {log:?}");
    let later = run(21_000, 45_000);
    assert!(!later.iter().any(|l| l.contains("stage")), "paused: {later:?}");
}
