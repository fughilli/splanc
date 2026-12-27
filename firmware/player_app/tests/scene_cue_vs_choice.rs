//! #1939 for scene cues (scene_ffi.rs, sched_ffi.rs): a cue is the user's choice of what
//! shows, from when it reached this lamp, and a choice they make later wins over it. A
//! cue waiting for its anchor is not glided to once the user loaded something else
//! here; a cue sent after their choice is. A cue counts as a choice (a share accepted
//! before it gives way); a gateway's catch-up cue (the mesh's dispatch) does not.
//! Harness as tests/scenes.rs (main.cpp's part). One flow test: process-global state.

use std::collections::HashMap;
use std::sync::Mutex;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{lm_clock_test_set_mono_us, lm_clock_tick};
use ledmapper_player_ffi::effect_store::lm_fxs_set_store;
use ledmapper_player_ffi::scene_ffi::{
    lm_scene_boot, lm_scene_handle, lm_scene_set_member,
};
use ledmapper_player_ffi::sched_ffi::{lm_sched_effect_slot, lm_sched_load, lm_sched_resolve, lm_sched_tick, TICK_NEED_FILE};
use ledmapper_player_ffi::{lm_fx_loads_not_user, lm_fx_user_chose_since, lm_player_handle, lm_player_init, lm_sched_apply};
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

/// submit_effect (activate, store), hand-encoded (the fxb field is capped in the
/// generated host type).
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

/// main.cpp's poll_schedule: tick, then the stored effect's record. Returns whether the
/// load is persisted as the boot effect.
fn poll(now_ms: i64) -> Option<bool> {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    unsafe { lm_clock_tick(core::ptr::null_mut()) };
    let bits = unsafe { lm_sched_tick(now_ms) };
    if bits & TICK_NEED_FILE == 0 {
        return None;
    }
    let mut id = [0u8; 64];
    let k = unsafe { lm_sched_resolve(core::ptr::null(), 0, id.as_mut_ptr(), id.len()) };
    if k <= 0 {
        return None;
    }
    let slot = unsafe { lm_sched_effect_slot(id.as_ptr(), k as usize) };
    assert!(slot >= 0);
    let rec = FS.lock().unwrap().as_ref().unwrap().get(&format!("fxs.{slot}")).cloned().unwrap();
    let (mut off, mut plen) = (0usize, 0usize);
    assert!(unsafe { lm_sched_load(rec.as_ptr(), rec.len(), &mut off, &mut plen) });
    Some(plen > 0)
}

fn frame(now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
    unsafe { lm_sched_apply(now_ms) };
}

fn crossfade(now_ms: i64) -> f64 {
    match handle_frame(&encode(CMsg::Hello(pb::Hello::default())), now_ms) {
        Some(SMsg::Welcome(w)) => w.crossfade().copied().unwrap_or(0.0),
        other => panic!("welcome expected, got {other:?}"),
    }
}



const RED: &str = "void update() {}\nvec3 shade(Led led) { return vec3(1.0, 0.0, 0.0); }";
const GREEN: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }";
const BLUE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.0, 1.0); }";

/// Wednesday 2026-11-25 06:59:00Z, ms.
const T0_MS: i64 = 1_795_589_940_000;

fn set_effect(id: &str, now_ms: i64) {
    let mut se = pb::SetEffect::default();
    se.r#effect_id = id.try_into().unwrap();
    handle_frame(&encode(CMsg::SetEffect(se)), now_ms);
}

/// Frames every 10 ms over [from, to].
fn frames(from: i64, to: i64) {
    let mut t = from;
    while t <= to {
        frame(t);
        t += 10;
    }
}

#[test]
fn a_later_user_choice_wins_over_a_waiting_scene_cue() {
    *FS.lock().unwrap() = Some(HashMap::new());
    lm_player_init(16);
    unsafe { lm_fxs_set_store(Some(fs_read), Some(fs_write), Some(fs_remove)) };
    assert!(matches!(submit("day", RED, false), Some(SMsg::ResultReady(_))));
    assert!(matches!(submit("pub", GREEN, true), Some(SMsg::ResultReady(_))));
    assert!(matches!(submit("follow", BLUE, true), Some(SMsg::ResultReady(_))));
    unsafe { lm_scene_boot(core::ptr::null(), 0) };
    unsafe { lm_scene_set_member(0x0203, [3u8].as_ptr(), 1) };
    let mut wc = pb::SetWallClock { unix_ms: T0_MS, err_ms: 5, r#pushed_by: pb::WallClockPusher::App, ..Default::default() };
    wc.set_at_device_ms(1000);
    handle_frame(&encode(CMsg::SetWallClock(wc)), 1000);
    let rock = scene_body("rock", &[entry(3, &[], "follow", 2000, 0.8), entry(0, &[], "pub", 500, 0.0)]);
    assert_eq!(scene_msg(&store(&rock), 1000).r#result, pb::SceneResult::SceneOk);

    // -- C during the cue's wait: cued at 1000 for device 6000 (staged at 1100), the user
    // sets "day" at 3000. No glide at 6000: what they chose stays.
    assert_eq!(scene_msg(&cue("rock", T0_MS + 5000, 0), 1000).r#result, pb::SceneResult::SceneOk);
    assert!(unsafe { lm_fx_user_chose_since(0, 999_000) && lm_fx_user_chose_since(1, 999_000) }, "a cue is a choice");
    assert_eq!(poll(1100), Some(true));
    set_effect("day", 3000);
    frames(5990, 8100);
    assert_eq!(crossfade(8100), 0.0, "the later choice stays: no glide to the cue's entry");

    // -- the reverse: "day" set at 9000, the cue at 9100 for device 11000. The cue wins.
    set_effect("day", 9000);
    assert_eq!(scene_msg(&cue("rock", T0_MS + 10_000, 0), 9100).r#result, pb::SceneResult::SceneOk);
    assert_eq!(poll(9200), Some(true));
    frames(10_990, 13_100);
    assert_eq!(crossfade(13_100), 1.0, "the cue after the choice glides");

    // -- a gateway's catch-up cue (the mesh's dispatch) is no user choice, and is not
    // overtaken by itself: it still glides.
    let jazz = scene_body("jazz", &[entry(3, &[], "pub", 1000, 0.0)]);
    assert_eq!(scene_msg(&store(&jazz), 13_500).r#result, pb::SceneResult::SceneOk);
    unsafe { lm_fx_loads_not_user(true) };
    assert_eq!(scene_msg(&cue("jazz", T0_MS + 14_000, 0), 14_000).r#result, pb::SceneResult::SceneOk);
    unsafe { lm_fx_loads_not_user(false) };
    assert!(!unsafe { lm_fx_user_chose_since(0, 13_999_000) || lm_fx_user_chose_since(1, 13_999_000) });
    assert_eq!(poll(14_100), Some(true));
    frames(14_990, 17_100);
    assert_eq!(crossfade(17_100), 0.0, "the catch-up's entry (deck A) glided to");
}
