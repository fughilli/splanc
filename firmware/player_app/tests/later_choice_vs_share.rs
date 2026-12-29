//! The user's newer choice stays when an older mesh share comes late (the case of #1939): a
//! share's effect A was sent first; while this lamp fetches it, or while it waits for its
//! switch time, the user loads C here or cues a scene. What they chose last is what shows,
//! before and after a restart. main.cpp's part (what is written to fx.pb, the frames, the
//! boot replay) is played here. The FFI state is process-global: the tests take turns.

use std::collections::HashMap;
use std::sync::Mutex;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{lm_clock_test_set_mono_us, lm_clock_tick};
use ledmapper_player_ffi::effect_store::lm_fxs_set_store;
use ledmapper_player_ffi::scene_ffi::{
    lm_scene_boot, lm_scene_handle, lm_scene_set_member, lm_scene_test_reset,
};
use ledmapper_player_ffi::sched_ffi::{lm_sched_effect_slot, lm_sched_load, lm_sched_resolve, lm_sched_tick, TICK_NEED_FILE};
use ledmapper_player_ffi::{
    lm_fx_shade, lm_fx_stage, lm_fx_stage_cancel, lm_fx_staged_apply, lm_fx_staged_take, lm_fx_update, lm_player_handle,
    lm_player_init, lm_sched_apply,
};
use ledmapper_schedule::scenes::{self, Entry, FILE_CAP, MAX_NODES};
use ledmapper_schedule::Writer;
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

fn varint(v: &mut Vec<u8>, mut n: u64) {
    while n >= 0x80 {
        v.push((n as u8) | 0x80);
        n >>= 7;
    }
    v.push(n as u8);
}

fn len_field(f: u32, b: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    varint(&mut v, u64::from((f << 3) | 2));
    varint(&mut v, b.len() as u64);
    v.extend_from_slice(b);
    v
}

fn uint_field(f: u32, n: u64) -> Vec<u8> {
    let mut v = Vec::new();
    varint(&mut v, u64::from(f << 3));
    varint(&mut v, n);
    v
}

/// submit_effect{id, fxb, activate, store?} for deck A, hand-encoded (the fxb field is
/// capped in the generated host type).
fn effect(id: &str, src: &str, store: bool) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]);
    if store {
        body.extend([5 << 3, 1]);
    }
    len_field(21, &body)
}

/// The scenes file main.cpp keeps.
static FILE: Mutex<Vec<u8>> = Mutex::new(Vec::new());

/// A scene arm, as main.cpp's scene_message: with the file, writing back a change.
fn scene_msg(frame: &[u8], now_ms: i64) -> pb::SceneState {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let file = FILE.lock().unwrap().clone();
    let mut next = vec![0u8; FILE_CAP];
    let mut nlen = 0usize;
    let mut out = vec![0u8; 2048];
    let n = unsafe {
        lm_scene_handle(
            frame.as_ptr(),
            frame.len(),
            file.as_ptr(),
            file.len(),
            next.as_mut_ptr(),
            next.len(),
            &mut nlen,
            now_ms,
            out.as_mut_ptr(),
            out.len(),
        )
    };
    assert!(n > 0, "lm_scene_handle returned {n}");
    if nlen != usize::MAX {
        *FILE.lock().unwrap() = next[..nlen].to_vec();
    }
    match decode(&out[..n as usize]) {
        Some(SMsg::SceneState(s)) => s,
        other => panic!("scene_state expected, got {other:?}"),
    }
}

fn entry(lamp_set: u8, nodes: &[u16], fx: &'static str, ms: u32, level: f32) -> Entry<'static> {
    let mut n = [0u16; MAX_NODES];
    n[..nodes.len()].copy_from_slice(nodes);
    Entry { lamp_set, nodes: n, n_nodes: nodes.len() as u8, effect_id: fx.as_bytes(), transition_ms: ms, brightness: level }
}

fn scene_body(id: &str, entries: &[Entry]) -> Vec<u8> {
    let mut b = [0u8; 512];
    let mut w = Writer::new(&mut b);
    scenes::write_scene(&mut w, id.as_bytes(), b"", entries);
    let n = w.written();
    b[..n].to_vec()
}

fn store(body: &[u8]) -> Vec<u8> {
    len_field(172, &len_field(1, body))
}

fn cue(id: &str, anchor_ms: i64, fade: u32) -> Vec<u8> {
    let mut b = len_field(1, id.as_bytes());
    if anchor_ms > 0 {
        b.extend(uint_field(2, anchor_ms as u64));
    }
    if fade > 0 {
        b.extend(uint_field(3, u64::from(fade)));
    }
    len_field(171, &b)
}

/// main.cpp's /lfs/fx.pb: the deck-A effect the lamp starts with.
static FX_PB: Mutex<Option<Vec<u8>>> = Mutex::new(None);

/// main.cpp's poll_schedule: tick, then the stored effect's record; a deck-A load is saved.
fn poll(now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    unsafe { lm_clock_tick(core::ptr::null_mut()) };
    if unsafe { lm_sched_tick(now_ms) } & TICK_NEED_FILE == 0 {
        return;
    }
    let mut id = [0u8; 64];
    let k = unsafe { lm_sched_resolve(core::ptr::null(), 0, id.as_mut_ptr(), id.len()) };
    if k <= 0 {
        return;
    }
    let slot = unsafe { lm_sched_effect_slot(id.as_ptr(), k as usize) };
    assert!(slot >= 0);
    let rec = FS.lock().unwrap().as_ref().unwrap().get(&format!("fxs.{slot}")).cloned().unwrap();
    let (mut off, mut plen) = (0usize, 0usize);
    assert!(unsafe { lm_sched_load(rec.as_ptr(), rec.len(), &mut off, &mut plen) });
    if plen > 0 {
        *FX_PB.lock().unwrap() = Some(rec[off..off + plen].to_vec());
    }
}

/// The lamp runs over [from, to]: a frame every 10 ms (the staged load when it is due, then
/// loopTask takes its outcome and saves a deck-A load), the schedule poll every 250 ms.
fn run(from: i64, to: i64) {
    for now in (from..=to).step_by(10) {
        if now % 250 == 0 {
            poll(now);
        }
        unsafe { lm_clock_test_set_mono_us(now * 1000) };
        if unsafe { lm_sched_apply(now) } & 8 != 0 {
            unsafe { lm_fx_staged_apply() };
        }
        let (mut f, mut n, mut d) = (core::ptr::null(), 0usize, 0u32);
        if unsafe { lm_fx_staged_take(&mut f, &mut n, &mut d) } == 1 && d == 0 {
            *FX_PB.lock().unwrap() = Some(unsafe { std::slice::from_raw_parts(f, n) }.to_vec());
        }
    }
}

/// The app loads `frame` on this lamp: answered, and saved.
fn load(frame: &[u8], now_ms: i64) {
    assert!(matches!(handle_frame(frame, now_ms), Some(SMsg::ResultReady(_))));
    *FX_PB.lock().unwrap() = Some(frame.to_vec());
}

/// The mesh has the share's effect here and stages it for `due` (show clock = device ms).
fn stage(frame: &[u8], due: u32, now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let mut replaced: *const u8 = core::ptr::null();
    assert!(unsafe { lm_fx_stage(frame.as_ptr(), frame.len(), due, now_ms, &mut replaced) } >= 0);
}

/// What LED 0 shows.
fn shown() -> &'static str {
    assert!(unsafe { lm_fx_update(0.0, 0.01, 0, 1) });
    let mut rgb = [0u8; 3];
    assert!(unsafe { lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()) });
    match rgb {
        [255, 0, 0] => "the share",
        [0, 0, 255] => "the direct load",
        [0, 255, 0] => "the scene",
        [255, 255, 255] => "the effect before",
        _ => panic!("shows {rgb:?}"),
    }
}

/// White, the share's red, the direct load's blue, the scene's green.
const BEFORE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(1.0, 1.0, 1.0); }";
const SHARE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(1.0, 0.0, 0.0); }";
const DIRECT: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.0, 1.0); }";
const SCENE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }";

/// Wednesday 2026-11-25 06:59:00Z, ms: the wall clock at device ms 1000.
const T0_MS: i64 = 1_795_589_940_000;

fn clocks(now_ms: i64) {
    handle_frame(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 0, ..Default::default() })), now_ms);
    let unix_ms = T0_MS + now_ms - 1000;
    let mut wc = pb::SetWallClock { unix_ms, err_ms: 5, r#pushed_by: pb::WallClockPusher::App, ..Default::default() };
    wc.set_at_device_ms(now_ms);
    handle_frame(&encode(CMsg::SetWallClock(wc)), now_ms);
}

static TURN: Mutex<()> = Mutex::new(());

/// A lamp that shows an effect, with a scene stored and its clocks set, at device ms 1000.
fn lamp() -> std::sync::MutexGuard<'static, ()> {
    let turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    *FS.lock().unwrap() = Some(HashMap::new());
    FILE.lock().unwrap().clear();
    unsafe { lm_scene_test_reset() };
    lm_player_init(16);
    unsafe { lm_fx_stage_cancel() };
    unsafe { lm_fxs_set_store(Some(fs_read), Some(fs_write), Some(fs_remove)) };
    assert!(matches!(handle_frame(&effect("scene", SCENE, true), 0), Some(SMsg::ResultReady(_))));
    load(&effect("before", BEFORE, false), 0);
    unsafe { lm_scene_boot(core::ptr::null(), 0) };
    unsafe { lm_scene_set_member(0x0203, [3u8].as_ptr(), 1) };
    clocks(1000);
    let evening = scene_body("evening", &[entry(3, &[], "scene", 500, 0.0)]);
    assert_eq!(scene_msg(&store(&evening), 1000).r#result, pb::SceneResult::SceneOk);
    assert_eq!(shown(), "the effect before");
    turn
}

/// The user cues the scene for `at_ms`.
fn cue_scene(now_ms: i64, at_ms: i64) {
    let c = cue("evening", T0_MS + at_ms - 1000, 0);
    assert_eq!(scene_msg(&c, now_ms).r#result, pb::SceneResult::SceneOk);
}

/// A restart: RAM is gone (a waiting share too), the lamp starts from its files.
fn restart() {
    unsafe { lm_fx_stage_cancel() };
    lm_player_init(16);
    let file = FILE.lock().unwrap().clone();
    unsafe { lm_scene_boot(file.as_ptr(), file.len()) };
    let fx = FX_PB.lock().unwrap().clone().expect("fx.pb");
    assert!(matches!(handle_frame(&fx, 100), Some(SMsg::ResultReady(_))));
}

#[test]
fn a_direct_load_while_the_share_waits_stays() {
    let _t = lamp();
    let a = effect("a", SHARE, false);
    stage(&a, 4000, 2000);
    load(&effect("c", DIRECT, false), 3000);
    run(3010, 6000);
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_direct_load_while_the_share_is_fetched_stays() {
    let _t = lamp();
    load(&effect("c", DIRECT, false), 3000);
    let a = effect("a", SHARE, false); // sent at 2000, here only now
    stage(&a, 4000, 3500);
    run(3510, 6000);
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_scene_cued_while_the_share_waits_stays() {
    let _t = lamp();
    let a = effect("a", SHARE, false);
    stage(&a, 5000, 2000);
    cue_scene(2500, 3000);
    run(2510, 4500);
    assert_eq!(shown(), "the scene", "the cue shows before the share's time");
    run(4510, 7000);
    assert_eq!(shown(), "the scene");
}

#[test]
fn a_direct_load_stays_after_a_restart_past_the_shares_time() {
    let _t = lamp();
    let a = effect("a", SHARE, false);
    stage(&a, 4000, 2000);
    load(&effect("c", DIRECT, false), 3000);
    run(3010, 6000);
    restart();
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_direct_load_stays_after_a_restart_before_the_shares_time() {
    let _t = lamp();
    let a = effect("a", SHARE, false);
    stage(&a, 4000, 2000);
    load(&effect("c", DIRECT, false), 3000);
    run(3010, 3500);
    restart();
    run(110, 6000);
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_cued_scene_stays_after_a_restart() {
    let _t = lamp();
    let a = effect("a", SHARE, false);
    stage(&a, 5000, 2000);
    cue_scene(2500, 3000);
    run(2510, 7000);
    restart();
    assert_eq!(shown(), "the scene");
}
