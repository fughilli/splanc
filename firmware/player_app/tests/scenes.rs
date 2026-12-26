//! Scenes on the player (scene_ffi.rs, docs/design/mesh-messaging.md §4) through the C
//! ABI, playing main.cpp's part (the scenes file, the stored-effect record, the render
//! task's frame starts): store a scene, cue it on the wall clock, this member's own entry
//! staged onto the hidden deck and glided to on its frame, the load kept as the boot
//! effect, a gateway's catch-up frames, a manual change ending the scene, the refusals.
//!
//! One flow test: the player, the clock and the schedule are process-global.

use std::collections::HashMap;
use std::sync::Mutex;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{lm_clock_test_set_mono_us, lm_clock_tick};
use ledmapper_player_ffi::effect_store::lm_fxs_set_store;
use ledmapper_player_ffi::scene_ffi::{
    lm_scene_boot, lm_scene_catch_up, lm_scene_handle, lm_scene_set_member, lm_scene_status_line,
};
use ledmapper_player_ffi::sched_ffi::{lm_sched_effect_slot, lm_sched_load, lm_sched_resolve, lm_sched_tick, TICK_NEED_FILE};
use ledmapper_player_ffi::{lm_player_handle, lm_player_init, lm_sched_apply};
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

fn decks(now_ms: i64) -> Vec<(String, u32, bool)> {
    match handle_frame(&encode(CMsg::ListEffects(pb::ListEffects::default())), now_ms) {
        Some(SMsg::EffectList(l)) => {
            l.r#effects.iter().map(|e| (e.r#effect_id.as_str().to_string(), e.r#deck, e.r#active)).collect()
        }
        other => panic!("effect_list expected, got {other:?}"),
    }
}

fn status() -> String {
    let mut b = [0u8; 160];
    let n = unsafe { lm_scene_status_line(b.as_mut_ptr(), b.len()) };
    String::from_utf8_lossy(&b[..n]).into_owned()
}

const RED: &str = "void update() {}\nvec3 shade(Led led) { return vec3(1.0, 0.0, 0.0); }";
const GREEN: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }";
const BLUE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.0, 1.0); }";

/// Wednesday 2026-11-25 06:59:00Z, ms.
const T0_MS: i64 = 1_795_589_940_000;

#[test]
fn scenes_end_to_end() {
    *FS.lock().unwrap() = Some(HashMap::new());
    lm_player_init(16);
    unsafe { lm_fxs_set_store(Some(fs_read), Some(fs_write), Some(fs_remove)) };
    assert!(matches!(submit("day", RED, false), Some(SMsg::ResultReady(_))));
    assert!(matches!(submit("pub", GREEN, true), Some(SMsg::ResultReady(_))));
    assert!(matches!(submit("follow", BLUE, true), Some(SMsg::ResultReady(_))));
    unsafe { lm_scene_boot(core::ptr::null(), 0) };
    // This member: node 0x0203, in lamp set 3.
    unsafe { lm_scene_set_member(0x0203, [3u8].as_ptr(), 1) };

    // The clock: UTC, T0 at device ms 1000.
    let mut wc = pb::SetWallClock { unix_ms: T0_MS, err_ms: 5, r#pushed_by: pb::WallClockPusher::App, ..Default::default() };
    wc.set_at_device_ms(1000);
    handle_frame(&encode(CMsg::SetWallClock(wc)), 1000);

    // -- store: the rock publishes, lamp set 3 follows (2 s), everyone else glows ------
    let rock = scene_body(
        "rock",
        &[entry(0, &[0x0102], "pub", 0, 0.0), entry(3, &[], "follow", 2000, 0.8), entry(0, &[], "pub", 500, 0.0)],
    );
    let st = scene_msg(&store(&rock), 1000);
    assert_eq!(st.r#result, pb::SceneResult::SceneOk);
    assert_eq!(st.r#ids.iter().map(|s| s.as_str()).collect::<Vec<_>>(), ["rock"]);
    assert!(st.r#current.is_empty() && st.r#missing.is_empty());
    // A scene whose entry for this member names an effect its store lacks: listed missing.
    let gone = scene_body("gone", &[entry(3, &[], "nowhere", 0, 0.0)]);
    let st = scene_msg(&store(&gone), 1000);
    assert_eq!(st.r#missing.iter().map(|s| s.as_str()).collect::<Vec<_>>(), ["nowhere"]);

    // -- cue it 5 s from now: this member's entry is lamp set 3's ----------------------
    let st = scene_msg(&cue("rock", T0_MS + 5000, 0), 1000);
    assert_eq!(st.r#result, pb::SceneResult::SceneOk);
    assert_eq!((st.r#current.as_str(), st.r#entry, st.r#effect_id.as_str()), ("rock", 1, "follow"));
    assert_eq!(st.r#cued_unix_ms, (T0_MS + 5000) as u64);
    assert!(status().starts_with("[scene] cue id=rock entry=1 effect=follow"), "{}", status());
    // The current scene is in the file: a reboot knows it.
    assert_eq!(scenes::current(&FILE.lock().unwrap()).id, b"rock");

    // Staged at the next schedule pass onto the hidden deck (B), persisted as the boot
    // effect although it is deck B (its frame loads onto deck A at boot).
    assert_eq!(poll(1100), Some(true));
    assert!(decks(1100).contains(&("follow".to_string(), 1, true)), "{:?}", decks(1100));
    // Nothing shows before its frame (device ms 6000); then a 2 s glide.
    frame(5990);
    assert_eq!(crossfade(5990), 0.0);
    frame(6000);
    frame(7000);
    let x = crossfade(7000);
    assert!((x - 0.5).abs() < 0.02, "half way: {x}");
    frame(8000);
    frame(8010);
    assert_eq!(crossfade(8010), 1.0);

    // -- a gateway's catch-up: the scene and the cue, each a relayed frame -------------
    let mut cu = [0u8; 768];
    let n = unsafe { lm_scene_catch_up(cu.as_mut_ptr(), cu.len()) } as usize;
    assert!(n > 0);
    let mut frames = Vec::new();
    let mut o = 0;
    while o < n {
        let l = u16::from_be_bytes([cu[o], cu[o + 1]]) as usize;
        frames.push(cu[o + 2..o + 2 + l].to_vec());
        o += 2 + l;
    }
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0], store(&rock), "store_scene{{rock}}");
    assert_eq!(frames[1], cue("rock", 0, 0), "cue_scene{{rock}} at once");

    // -- get_scenes{id}: the scene whole -------------------------------------------------
    let st = scene_msg(&len_field(173, &len_field(1, b"rock")), 9000);
    let sc = st.scene().expect("the scene");
    assert_eq!(sc.r#entries.len(), 3);
    assert_eq!(sc.r#entries[1].r#effect_id.as_str(), "follow");

    // -- the refusals ------------------------------------------------------------------
    assert_eq!(scene_msg(&cue("nope", 0, 0), 9000).r#result, pb::SceneResult::SceneNotFound);
    assert_eq!(scene_msg(&cue("gone", 0, 0), 9000).r#result, pb::SceneResult::SceneNoEffect);
    assert_eq!(scene_msg(&store(&scene_body("bad", &[])), 9000).r#result, pb::SceneResult::SceneBad);

    // -- a reboot: the scene shown last is current again; its effect is the boot effect --
    let file = FILE.lock().unwrap().clone();
    unsafe { lm_scene_boot(file.as_ptr(), file.len()) };
    let st = scene_msg(&len_field(173, &[]), 9000);
    assert_eq!((st.r#current.as_str(), st.r#effect_id.as_str()), ("rock", "follow"));

    // -- a manual change ends the scene: no catch-up sends it any more -----------------
    let mut se = pb::SetEffect::default();
    se.r#effect_id = "day".try_into().unwrap();
    handle_frame(&encode(CMsg::SetEffect(se)), 9100);
    assert_eq!(unsafe { lm_scene_catch_up(cu.as_mut_ptr(), cu.len()) }, 0);
    assert!(scene_msg(&len_field(173, &[]), 9100).r#current.is_empty());

    // -- a member no entry names keeps what it shows ------------------------------------
    unsafe { lm_scene_set_member(0x0909, core::ptr::null(), 0) };
    let only = scene_body("only", &[entry(0, &[0x0102], "pub", 0, 0.0)]);
    scene_msg(&store(&only), 9200);
    let st = scene_msg(&cue("only", 0, 0), 9200);
    assert_eq!((st.r#result, st.r#entry), (pb::SceneResult::SceneOk, -1));
    assert_eq!(poll(9300), None, "nothing staged");
}
