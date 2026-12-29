//! The user's newer choice stays when an older mesh share comes late (the case of #1939): a
//! share's effect A was sent first; while this lamp fetches it, or while it waits for its
//! switch time, the user loads C here or cues a scene. What they chose last is what shows,
//! before and after a restart. main.cpp's part (what is written to fx.pb, the frames, the
//! boot replay) is played here. The FFI state is process-global: the tests take turns.

use std::collections::HashMap;
use std::sync::Mutex;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{lm_clock_mesh, lm_clock_mesh_clear, lm_clock_test_reset, lm_clock_test_set_mono_us, lm_clock_tick};
use ledmapper_player_ffi::effect_store::lm_fxs_set_store;
use ledmapper_player_ffi::scene_ffi::{
    lm_scene_boot, lm_scene_handle, lm_scene_set_member, lm_scene_test_reset,
};
use ledmapper_player_ffi::loop_ffi::{
    lm_loop_finish, lm_loop_handle, lm_loop_load, lm_loop_resolve, lm_loop_start, lm_loop_test_age_manual, lm_loop_test_reset,
    lm_loop_tick, TICK_NEED_FILE as LOOP_NEED_FILE,
};
use ledmapper_player_ffi::sched_ffi::{
    lm_sched_boot, lm_sched_effect_slot, lm_sched_handle, lm_sched_load, lm_sched_resolve, lm_sched_tick, TICK_NEED_FILE,
};
use ledmapper_player_ffi::{
    lm_fx_shade, lm_fx_stage, lm_fx_stage_cancel, lm_fx_staged_apply, lm_fx_staged_take, lm_fx_update, lm_player_handle,
    lm_player_init, lm_sched_apply, STAGE_SUPERSEDED,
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
    effect_on(0, id, src, store)
}

fn effect_on(deck: u64, id: &str, src: &str, store: bool) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]);
    if deck > 0 {
        body.extend(uint_field(4, deck));
    }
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

/// main.cpp's files of schedule rules and of loop 1.
static RULES: Mutex<Vec<u8>> = Mutex::new(Vec::new());
static LOOP: Mutex<Vec<u8>> = Mutex::new(Vec::new());

/// One schedule rule: at 07:00:00 (device ms 61000).
fn rule_at_seven(action: pb::ScheduleRule_::Action, now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let mut m = pb::SetSchedule::default();
    m.r#rules.push(pb::ScheduleRule { id: 1, minute_of_day: 420, action: Some(action), ..Default::default() }).unwrap();
    let frame = encode(CMsg::SetSchedule(m));
    let (mut next, mut out, mut n) = (vec![0u8; FILE_CAP], vec![0u8; 2048], 0usize);
    let (f, o) = (next.as_mut_ptr(), out.as_mut_ptr());
    let k = unsafe { lm_sched_handle(frame.as_ptr(), frame.len(), core::ptr::null(), 0, f, FILE_CAP, &mut n, o, 2048) };
    match decode(&out[..k as usize]) {
        Some(SMsg::ScheduleState(s)) => assert_eq!(s.r#result, pb::ScheduleResult::Ok),
        other => panic!("schedule_state expected, got {other:?}"),
    }
    *RULES.lock().unwrap() = next[..n].to_vec();
}

/// A loop arm, as main.cpp's loop_message (one loop, one file).
fn loop_arm(msg: CMsg, now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let frame = encode(msg);
    let file = LOOP.lock().unwrap().clone();
    let (mut next, mut out) = (vec![0u8; 4096], vec![0u8; 4096]);
    let (mut n, mut slot, mut rm) = (0usize, 0i32, 0u32);
    let (f, o) = (next.as_mut_ptr(), out.as_mut_ptr());
    let k = unsafe {
        lm_loop_handle(frame.as_ptr(), frame.len(), file.as_ptr(), file.len(), f, 4096, &mut n, &mut slot, &mut rm, now_ms, o, 4096)
    };
    match decode(&out[..k as usize]) {
        Some(SMsg::LoopState(s)) => assert_eq!(s.result, pb::LoopResult::Ok),
        other => panic!("loop_state expected, got {other:?}"),
    }
    if n != usize::MAX {
        *LOOP.lock().unwrap() = next[..n].to_vec();
    }
}

/// main.cpp's poll_loop.
fn poll_loop(now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    if unsafe { lm_loop_tick(now_ms, true, true) } & LOOP_NEED_FILE == 0 {
        return;
    }
    let file = LOOP.lock().unwrap().clone();
    unsafe { lm_loop_start(file.as_ptr(), file.len(), now_ms) };
    let mut id = [0u8; 64];
    let k = unsafe { lm_loop_resolve(file.as_ptr(), file.len(), id.as_mut_ptr(), id.len()) };
    if k > 0 {
        let slot = unsafe { lm_sched_effect_slot(id.as_ptr(), k as usize) };
        let rec = FS.lock().unwrap().as_ref().unwrap().get(&format!("fxs.{slot}")).cloned().unwrap();
        let mut kp = [0u8; 96];
        let kn = unsafe { lm_loop_load(rec.as_ptr(), rec.len(), file.as_ptr(), file.len(), kp.as_mut_ptr(), kp.len()) };
        assert!(kn >= 0);
        unsafe { lm_loop_finish(file.as_ptr(), file.len(), kp.as_ptr(), kn as usize) };
    }
}

/// main.cpp's poll_schedule: tick, then the stored effect's record; a deck-A load is saved.
fn poll(now_ms: i64) {
    poll_loop(now_ms);
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    unsafe { lm_clock_tick(core::ptr::null_mut()) };
    if unsafe { lm_sched_tick(now_ms) } & TICK_NEED_FILE == 0 {
        return;
    }
    let mut id = [0u8; 64];
    let rules = RULES.lock().unwrap().clone();
    let k = unsafe { lm_sched_resolve(rules.as_ptr(), rules.len(), id.as_mut_ptr(), id.len()) };
    if k <= 0 {
        return;
    }
    let slot = unsafe { lm_sched_effect_slot(id.as_ptr(), k as usize) };
    assert!(slot >= 0);
    let rec = FS.lock().unwrap().as_ref().unwrap().get(&format!("fxs.{slot}")).cloned().unwrap();
    let (mut off, mut plen) = (0usize, 0usize);
    // False: a cue the user overtook in the poll it was to load in.
    let loaded = unsafe { lm_sched_load(rec.as_ptr(), rec.len(), &mut off, &mut plen) };
    if loaded && plen > 0 {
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

/// The mesh has the share's effect here and stages it for `due` (show clock = device ms); the
/// lamp first heard of the share at `since_ms`. False: not taken, the user chose since.
fn stage(frame: &[u8], due: u32, now_ms: i64, since_ms: i64) -> bool {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let mut replaced: *const u8 = core::ptr::null();
    let r = unsafe { lm_fx_stage(frame.as_ptr(), frame.len(), due, now_ms, since_ms * 1000, &mut replaced) };
    assert!(r == 1 || r == STAGE_SUPERSEDED, "lm_fx_stage returned {r}");
    r == 1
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

/// The clocks as after power-on. The time first: a reset at the time of the test before would
/// see the start at 0 as a step back.
fn power_on() {
    unsafe { lm_clock_test_set_mono_us(0) };
    unsafe { lm_clock_test_reset() };
    unsafe { lm_clock_mesh_clear() };
}

/// The user loads the direct effect on deck A at `now_ms`, while a cue still waits.
fn choose_while_the_cue_waits(now_ms: i64) {
    assert_eq!(shown(), "the effect before", "the cue still waits");
    load(&effect("c", DIRECT, false), now_ms);
    assert_eq!(shown(), "the direct load");
}

/// A lamp that shows an effect, with a scene stored and its clocks set, at device ms 1000.
fn lamp() -> std::sync::MutexGuard<'static, ()> {
    let turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    *FS.lock().unwrap() = Some(HashMap::new());
    FILE.lock().unwrap().clear();
    RULES.lock().unwrap().clear();
    LOOP.lock().unwrap().clear();
    power_on();
    unsafe { lm_scene_test_reset() };
    lm_player_init(16);
    unsafe { lm_fx_stage_cancel() };
    unsafe { lm_loop_test_reset() };
    assert_eq!(unsafe { lm_sched_boot(core::ptr::null(), 0, core::ptr::null(), 0) }, 0);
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
    power_on();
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
    assert!(stage(&a, 4000, 2000, 2000));
    load(&effect("c", DIRECT, false), 3000);
    run(3010, 6000);
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_direct_load_while_the_share_is_fetched_stays() {
    let _t = lamp();
    load(&effect("c", DIRECT, false), 3000);
    let a = effect("a", SHARE, false);
    assert!(!stage(&a, 4000, 3500, 2000), "heard of at 2000, fetched only now");
    run(3510, 6000);
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_scene_cued_while_the_share_waits_stays() {
    let _t = lamp();
    let a = effect("a", SHARE, false);
    assert!(stage(&a, 5000, 2000, 2000));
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
    assert!(stage(&a, 4000, 2000, 2000));
    load(&effect("c", DIRECT, false), 3000);
    run(3010, 6000);
    restart();
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_direct_load_stays_after_a_restart_before_the_shares_time() {
    let _t = lamp();
    let a = effect("a", SHARE, false);
    assert!(stage(&a, 4000, 2000, 2000));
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
    assert!(stage(&a, 5000, 2000, 2000));
    cue_scene(2500, 3000);
    run(2510, 7000);
    restart();
    assert_eq!(shown(), "the scene");
}

#[test]
fn a_share_sent_after_the_direct_load_wins() {
    let _t = lamp();
    load(&effect("c", DIRECT, false), 2000);
    let a = effect("a", SHARE, false);
    assert!(stage(&a, 4000, 3000, 2500));
    run(3010, 6000);
    assert_eq!(shown(), "the share");
    restart();
    assert_eq!(shown(), "the share");
}

#[test]
fn a_share_sent_after_the_cue_wins() {
    let _t = lamp();
    cue_scene(2500, 3000);
    run(2510, 4500);
    let a = effect("a", SHARE, false);
    assert!(stage(&a, 6000, 5500, 5000));
    run(5510, 7000);
    restart();
    assert_eq!(shown(), "the share");
}

#[test]
fn a_direct_load_while_a_scene_cue_waits_stays() {
    let _t = lamp();
    cue_scene(2500, 5000);
    run(2510, 2990);
    choose_while_the_cue_waits(3000);
    run(3010, 7000);
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_direct_load_while_a_scene_cue_waits_stays_after_a_restart() {
    let _t = lamp();
    cue_scene(2500, 5000);
    run(2510, 2990);
    choose_while_the_cue_waits(3000);
    run(3010, 7000);
    restart();
    assert_eq!(shown(), "the direct load");
}

/// What the choice cancels is the waiting cue, whatever its lead (the app's is 1.5 s, the
/// agent's up to 60 s): the lamp keeps the choice, also after a restart.
fn a_cue_far_ahead_yields_to_a_choice() {
    cue_scene(2500, 62_500);
    run(2510, 9990);
    choose_while_the_cue_waits(10_000);
    run(10_010, 65_000);
    assert_eq!(shown(), "the direct load");
    restart();
    assert_eq!(shown(), "the direct load");
}

#[test]
fn a_cue_far_ahead_yields_to_a_choice_on_the_lamp_itself() {
    let _t = lamp();
    a_cue_far_ahead_yields_to_a_choice();
}

/// Mesh time here: 7 s ahead of this member's own.
fn on_the_mesh(now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    let wall_minus_local = (T0_MS - 1000) * 1000;
    unsafe { lm_clock_mesh(wall_minus_local, wall_minus_local - 7_000_000, i64::MIN, 5000, 1, 0x0101, false) };
}

#[test]
fn a_cue_far_ahead_yields_to_a_choice_on_a_mesh_member() {
    let _t = lamp();
    on_the_mesh(1500);
    a_cue_far_ahead_yields_to_a_choice();
}

#[test]
fn a_cue_far_ahead_shows_at_its_time_on_the_lamp_itself_and_on_a_mesh_member() {
    for member in [false, true] {
        let _t = lamp();
        if member {
            on_the_mesh(1500);
        }
        cue_scene(2500, 62_500);
        run(2510, 62_400);
        assert_eq!(shown(), "the effect before");
        run(62_410, 65_000);
        assert_eq!(shown(), "the scene");
    }
}

#[test]
fn a_cue_sent_after_the_choice_wins() {
    let _t = lamp();
    load(&effect("c", DIRECT, false), 2000);
    cue_scene(2500, 4000);
    run(2510, 6000);
    assert_eq!(shown(), "the scene");
    restart();
    assert_eq!(shown(), "the scene");
}

#[test]
fn a_cue_sent_after_a_choice_that_cancelled_one_wins() {
    let _t = lamp();
    cue_scene(2500, 5000);
    run(2510, 2990);
    choose_while_the_cue_waits(3000);
    run(3010, 3490);
    cue_scene(3500, 8000);
    run(3510, 7900);
    assert_eq!(shown(), "the direct load", "not at the cancelled cue's time");
    run(7910, 10_000);
    assert_eq!(shown(), "the scene");
}

/// A cue waited and the choice cancelled it; what is automatic comes at its time regardless.
fn a_choice_over_a_cue() {
    cue_scene(2500, 5000);
    run(2510, 2990);
    choose_while_the_cue_waits(3000);
}

#[test]
fn a_schedule_rule_comes_after_the_choice() {
    use pb::ScheduleRule_::Action as A;
    let id = |v: &str| micropb::heapless::String::try_from(v).unwrap();
    for (what, action) in [
        ("effect", A::Effect(pb::ScheduleEffect { effect_id: id("scene"), crossfade_ms: 500 })),
        ("scene", A::Scene(pb::ScheduleScene { scene_id: micropb::heapless::String::try_from("evening").unwrap() })),
    ] {
        // The choice long before the rule fires, and within the 2 s it is handed out ahead.
        for choice_ms in [30_000, 60_500] {
            let _t = lamp();
            run(1010, 1990); // the boot reconcile, with no rules yet
            rule_at_seven(action.clone(), 2000);
            a_choice_over_a_cue();
            run(3010, choice_ms - 10);
            load(&effect("c", DIRECT, false), choice_ms);
            run(choice_ms + 10, 60_900);
            assert_eq!(shown(), "the direct load", "{what} rule, choice at {choice_ms}");
            run(60_910, 63_000);
            assert_eq!(shown(), "the scene", "{what} rule, choice at {choice_ms}");
        }
    }
}

#[test]
fn a_playlists_step_comes_after_the_choice() {
    let _t = lamp();
    assert!(matches!(handle_frame(&effect("other", BEFORE, true), 1000), Some(SMsg::ResultReady(_))));
    let mut l = pb::Loop { id: 1, crossfade_ms: 500, ..Default::default() };
    for e in ["other", "scene"] {
        let effect_id = micropb::heapless::String::try_from(e).unwrap();
        l.entries.push(pb::LoopEntry { effect_id, duration_s: 20, ..Default::default() }).unwrap();
    }
    let mut m = pb::SetLoop::default();
    m.set_loop(l);
    loop_arm(CMsg::SetLoop(m), 1000);
    a_choice_over_a_cue();
    run(3010, 3990);
    let mut play = pb::LoopControl { action: pb::LoopAction::Play, loop_id: 1, ..Default::default() };
    play.set_anchor_unix_ms(T0_MS + 3000); // device ms 4000
    loop_arm(CMsg::LoopControl(play), 4000);
    run(4010, 9990);
    assert_eq!(shown(), "the effect before", "entry 0");
    // A choice pauses the run (its own rule, 15 min); then its steps come again.
    load(&effect_on(1, "c", DIRECT, false), 10_000); // onto the deck that shows
    run(10_010, 11_990);
    assert_eq!(shown(), "the direct load");
    unsafe { lm_loop_test_age_manual() };
    run(12_000, 20_000);
    assert_eq!(shown(), "the effect before", "the run is back in entry 0");
    run(20_010, 26_000);
    assert_eq!(shown(), "the scene", "entry 1 at its time");
}

/// Two cues in a row (#2287): the second replaces the first and shows at its own time.
#[test]
fn a_second_cue_shows_at_its_own_time() {
    let _t = lamp();
    assert!(matches!(handle_frame(&effect("scene2", SHARE, true), 1000), Some(SMsg::ResultReady(_))));
    let night = scene_body("night", &[entry(3, &[], "scene2", 500, 0.0)]);
    assert_eq!(scene_msg(&store(&night), 1000).r#result, pb::SceneResult::SceneOk);
    cue_scene(2500, 5000);
    run(2510, 2990);
    assert_eq!(scene_msg(&cue("night", T0_MS + 9000 - 1000, 0), 3000).r#result, pb::SceneResult::SceneOk);
    run(3010, 8900);
    assert_eq!(shown(), "the effect before", "not at the first cue's time");
    run(8910, 11_000);
    assert_eq!(shown(), "the share", "the second scene's effect");
}

/// A cue whose time has come has shown: a later one does not undo it.
#[test]
fn a_second_cue_after_the_first_showed_follows_it() {
    let _t = lamp();
    assert!(matches!(handle_frame(&effect("scene2", SHARE, true), 1000), Some(SMsg::ResultReady(_))));
    let night = scene_body("night", &[entry(3, &[], "scene2", 500, 0.0)]);
    assert_eq!(scene_msg(&store(&night), 1000).r#result, pb::SceneResult::SceneOk);
    cue_scene(2500, 4000);
    run(2510, 5990);
    assert_eq!(shown(), "the scene");
    assert_eq!(scene_msg(&cue("night", T0_MS + 9000 - 1000, 0), 6000).r#result, pb::SceneResult::SceneOk);
    run(6010, 8900);
    assert_eq!(shown(), "the scene");
    run(8910, 11_000);
    assert_eq!(shown(), "the share", "the second scene's effect");
}
