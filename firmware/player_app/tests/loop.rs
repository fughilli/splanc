//! Loop mode (loop_ffi.rs, docs/design/loop-mode.md) through the C ABI, playing
//! main.cpp's part (the loop files, the run record, the stored-effect records, the
//! render task's frame starts): set / page / list loops, play, the boundary staged
//! 2 s ahead onto the hidden deck and glided on its frame, the manual pause and its
//! 15 min resume (D-713), a live show passing a boundary, a reboot landing back in
//! sync, and that nothing but a start / stop writes flash.
//!
//! Then the clock corrected under a planned boundary (network time after a restart, the
//! mesh's time): it moves with the clock, once, whichever way.
//!
//! The player, the clock and the loop state are process-global: one test at a time
//! ([`SERIAL`]).

use std::collections::HashMap;
use std::sync::Mutex;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{
    lm_clock_boot, lm_clock_mesh, lm_clock_save, lm_clock_test_reset, lm_clock_test_set_mono_us, lm_clock_tick,
};
use ledmapper_player_ffi::effect_store::lm_fxs_set_store;
use ledmapper_player_ffi::loop_ffi::{
    lm_loop_boot_run, lm_loop_boot_slot, lm_loop_file_for, lm_loop_file_slot, lm_loop_finish, lm_loop_handle,
    lm_loop_load, lm_loop_no_memory, lm_loop_owns, lm_loop_resolve, lm_loop_run_record, lm_loop_start, lm_loop_status_line, lm_loop_test_age_manual,
    lm_loop_test_reset, lm_loop_tick, RECORD_LEN, SLOT_TMP, TICK_NEED_FILE, TICK_RECORD,
};
use ledmapper_player_ffi::sched_ffi::lm_sched_effect_slot;
use ledmapper_player_ffi::{lm_player_handle, lm_player_init, lm_sched_apply, FEATURES};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

static SERIAL: Mutex<()> = Mutex::new(());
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
    let mut next = vec![0u8; (file.len() + frame.len()).min(4096)]; // as main.cpp sizes it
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

fn on_deck(now_ms: i64, deck: u32) -> String {
    decks(now_ms).into_iter().find(|d| d.1 == deck && d.2).map(|d| d.0).unwrap_or_default()
}

fn now_state(now_ms: i64) -> pb::LoopNow {
    let mut m = pb::GetLoops::default();
    m.loop_id = 0;
    let s = arm(CMsg::GetLoops(m), now_ms);
    s.now().cloned().expect("a run")
}

const RED: &str = "void update() {}\nvec3 shade(Led led) { return vec3(1.0, 0.0, 0.0); }";
const GREEN: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }";
const BLUE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.0, 1.0); }";

/// UTC ms at device ms 1000 (Wednesday 2026-11-25 07:00:00Z).
const T0_MS: i64 = 1_795_590_000_000;

#[test]
fn loops_end_to_end() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    unsafe { lm_clock_test_reset() };
    *FS.lock().unwrap() = Some(HashMap::new());
    *LOOPS.lock().unwrap() = Some(HashMap::new());
    *RECORD_WRITES.lock().unwrap() = 0;
    lm_player_init(16);
    unsafe { lm_loop_test_reset() };
    assert!(FEATURES.contains(&"loop"), "the app shows its loop screens only on \"loop\"");
    unsafe { lm_fxs_set_store(Some(fs_read), Some(fs_write), Some(fs_remove)) };
    store("red", RED, true); // deck A shows red
    store("green", GREEN, false);
    store("blue", BLUE, false);

    let mut wc = pb::SetWallClock { unix_ms: T0_MS, err_ms: 5, r#pushed_by: pb::WallClockPusher::App, ..Default::default() };
    wc.set_at_device_ms(1000);
    handle_frame(&encode(CMsg::SetWallClock(wc)), 1000);

    // -- set + list ------------------------------------------------------------------
    let st = set_loop(
        a_loop(1, "evening", &[entry("red", 20, 0), entry("green", 20, 2000), entry("blue", 20, 0)]),
        false,
        0,
        1000,
    );
    assert_eq!(st.result, pb::LoopResult::Ok);
    assert_eq!((st.capacity, st.max_entries, st.loops.len()), (4, 16, 1));
    assert_eq!((st.loops[0].id, st.loops[0].n_entries, st.loops[0].cycle_s), (1, 3, 60));
    assert_eq!(st.loops[0].name.as_str(), "evening");
    assert_eq!(st.r#loop().map(|l| l.entries.len()), Some(3));
    // A bad loop (a fade longer than half its entry) is refused, nothing stored.
    let st = set_loop(a_loop(3, "bad", &[entry("red", 10, 6000)]), false, 0, 1000);
    assert_eq!(st.result, pb::LoopResult::BadLoop);
    assert_eq!(st.loops.len(), 1);

    // -- paging: 10 entries in two pages, assembled in the temp ------------------------
    let ten: Vec<_> = (0..10).map(|i| entry(["red", "green", "blue"][i % 3], 10, 0)).collect();
    let st = set_loop(a_loop(2, "long", &ten[..8]), true, 0, 1000);
    assert_eq!(st.result, pb::LoopResult::Ok);
    assert!(LOOPS.lock().unwrap().as_ref().unwrap().contains_key(&SLOT_TMP));
    // Out of order: refused, the temp dropped.
    let mut stray = a_loop(2, "", &ten[8..]);
    stray.crossfade_ms = 0;
    assert_eq!(set_loop(stray.clone(), false, 4, 1000).result, pb::LoopResult::BadLoop);
    assert!(!LOOPS.lock().unwrap().as_ref().unwrap().contains_key(&SLOT_TMP));
    set_loop(a_loop(2, "long", &ten[..8]), true, 0, 1000);
    let st = set_loop(stray, false, 8, 1000);
    assert_eq!(st.result, pb::LoopResult::Ok);
    assert!(!LOOPS.lock().unwrap().as_ref().unwrap().contains_key(&SLOT_TMP));
    let two = st.loops.iter().find(|l| l.id == 2).unwrap();
    assert_eq!((two.n_entries, two.cycle_s), (10, 100));
    let st = arm(CMsg::GetLoops(pb::GetLoops { loop_id: 2, entry_offset: 8 }), 1000);
    assert_eq!((st.entry_offset, st.r#loop().map(|l| l.entries.len())), (8, Some(2)));
    // Effects the store lacks are reported, the loop still stored.
    let st = set_loop(a_loop(4, "gaps", &[entry("red", 10, 0), entry("nope", 10, 0)]), false, 0, 1000);
    assert_eq!(st.result, pb::LoopResult::Ok);
    assert_eq!(st.missing.iter().map(|s| s.as_str()).collect::<Vec<_>>(), ["nope"]);
    assert_eq!(st.loops.iter().find(|l| l.id == 4).unwrap().missing, 1);
    // Full: a fifth loop is refused.
    assert_eq!(set_loop(a_loop(5, "x", &[entry("red", 10, 0)]), false, 0, 1000).result, pb::LoopResult::Ok);
    assert_eq!(set_loop(a_loop(6, "y", &[entry("red", 10, 0)]), false, 0, 1000).result, pb::LoopResult::Full);
    assert_eq!(arm(CMsg::DeleteLoop(pb::DeleteLoop { id: 5, all: false }), 1000).loops.len(), 3);

    // -- play, anchored at 07:00:00 (device 1000): the catch-up loads entry 0 (red) onto
    // the hidden deck B and fades it in over the loop's 1 s -----------------------------
    let st = control(pb::LoopAction::Play, 1, Some(T0_MS), 1000);
    assert_eq!(st.result, pb::LoopResult::Ok);
    let log = poll(1000);
    assert_eq!(*RECORD_WRITES.lock().unwrap(), 1, "the run record is written once, at the start");
    assert!(RECORD.lock().unwrap().is_some());
    assert!(log.iter().any(|l| l == "[loop] stage id=1 idx=0 in_ms=0 deck=1"), "{log:?}");
    assert_eq!(on_deck(1000, 1), "red");
    run(1000, 2100);
    assert_eq!(crossfade(2100), 1.0);
    let n = now_state(2100);
    assert_eq!((n.loop_id, n.entry_index, n.n_entries, n.anchor_unix_ms), (1, 0, 3, T0_MS));
    assert_eq!(n.source, pb::LoopSource::Control);

    // -- the boundary at +20 s: staged 2 s ahead onto the hidden deck, glided on its frame --
    let log = run(2100, 18_900);
    assert!(!log.iter().any(|l| l.contains("stage")), "not before 2 s ahead: {log:?}");
    let log = run(18_900, 19_250);
    assert!(log.iter().any(|l| l.starts_with("[loop] stage id=1 idx=1 in_ms=")), "{log:?}");
    assert_eq!(on_deck(19_250, 0), "green", "loaded onto deck A ahead of time");
    assert_eq!(crossfade(19_250), 1.0, "nothing shows of it yet");
    let log = run(19_250, 21_000);
    assert_eq!(crossfade(21_000), 1.0);
    let log2 = run(21_000, 22_000);
    let all: Vec<_> = log.iter().chain(log2.iter()).collect();
    assert!(all.iter().any(|l| l.starts_with("[loop] boundary id=1 idx=1 late_ms=0")), "{all:?}");
    assert!((crossfade(22_000) - 0.5).abs() < 0.02, "the entry's 2 s fade: {}", crossfade(22_000));
    let log = run(22_000, 23_500);
    assert_eq!(crossfade(23_500), 0.0);
    // The glide's 2 s to the frame it ended on (23 000); the poll on the 256 ms grid
    // noticed it 40 ms later.
    assert!(log.iter().any(|l| l == "[loop] xf_done id=1 idx=1 ms=2000 lag_ms=40"), "{log:?}");
    assert_eq!(*RECORD_WRITES.lock().unwrap(), 1, "no flash write per entry");

    // -- +40 s: blue onto deck B (now hidden), the loop's 1 s fade --------------------
    run(23_500, 41_000);
    assert_eq!(on_deck(41_000, 1), "blue");
    // The loop task is held up across the whole glide (a TLS handshake after a reset,
    // loop_fire_netstack): render glides on its frames; the glide is still reported as
    // its 1 s, the hold as the lag (HITL had reported 1152 ms against 1000).
    let mut t = 41_000;
    while t < 42_200 {
        frame(t);
        t += 8;
    }
    let log = poll(42_200);
    assert!(log.iter().any(|l| l == "[loop] xf_done id=1 idx=2 ms=1000 lag_ms=200"), "{log:?}");
    run(42_200, 42_300);
    assert_eq!(crossfade(42_300), 1.0);
    assert_eq!(now_state(42_300).entry_index, 2);

    // -- a mesh catch-up (a member back on the mesh) leaves what shows to the run ---------
    let mut xf = pb::SetCrossfade { position: 0.3, ..Default::default() };
    xf.mode = 0;
    let xf_frame = encode(CMsg::SetCrossfade(xf.clone()));
    let bright = encode(CMsg::SetBrightness(pb::SetBrightness { brightness: 0.5, ..Default::default() }));
    assert!(unsafe { lm_loop_owns(xf_frame.as_ptr(), xf_frame.len()) });
    assert!(!unsafe { lm_loop_owns(bright.as_ptr(), bright.len()) });

    // -- a manual change pauses it (D-713); boundaries pass; 15 min later it fades back --
    handle_frame(&encode(CMsg::SetCrossfade(xf)), 45_000);
    let log = run(45_000, 63_000);
    assert!(log.iter().any(|l| l == "[loop] pause id=1 why=1"), "{log:?}");
    assert!(!log.iter().any(|l| l.contains("stage")), "paused: {log:?}");
    let n = now_state(63_000);
    assert_eq!(n.paused, pb::LoopPause::Manual);
    assert!((881..=882).contains(&n.resume_in_s), "18 s of 15 min gone: {}", n.resume_in_s);
    unsafe { lm_loop_test_age_manual() };
    let log = run(63_000, 65_000);
    assert!(log.iter().any(|l| l == "[loop] resume id=1"), "{log:?}");
    // The entry in force at +64 s: cycle 1, entry 0 (red), onto the hidden deck (0.3 -> B).
    assert!(log.iter().any(|l| l.starts_with("[loop] stage id=1 idx=0 in_ms=0 deck=1")), "{log:?}");
    assert_eq!(on_deck(65_000, 1), "red");
    assert_eq!(crossfade(65_000), 1.0);

    // -- a live show (D-567) passes the +80 s boundary; the next one steps ----------------
    let mut su = pb::SetUniforms { seq: 7, ..Default::default() };
    su.deck = 1;
    handle_frame(&encode(CMsg::SetUniforms(su)), 75_000);
    let log = run(75_000, 82_000);
    assert!(log.iter().any(|l| l.starts_with("[loop] skip id=1 idx=1 why=1")), "{log:?}");
    assert!(!log.iter().any(|l| l.contains("stage")), "{log:?}");
    assert_eq!(on_deck(82_000, 1), "red");

    // -- a reboot: the record + the files bring it back on the entry the time says --------
    let rec = RECORD.lock().unwrap().clone().unwrap();
    unsafe { lm_loop_test_reset() };
    for s in 0..4 {
        let f = loop_file(s);
        unsafe { lm_loop_boot_slot(s as u32, if f.is_empty() { core::ptr::null() } else { f.as_ptr() }, f.len()) };
    }
    assert!(unsafe { lm_loop_boot_run(rec.as_ptr(), rec.len()) });
    // +125 s = cycle 2, +5 s: entry 0 (red), which shows: it just goes on.
    let log = poll(126_000);
    assert!(log.iter().any(|l| l.starts_with("[loop] play id=1 anchor_ms=1795590000000")), "{log:?}");
    let n = now_state(126_000);
    assert_eq!((n.entry_index, n.cycle, n.anchor_unix_ms), (0, 2, T0_MS));
    assert_eq!(*RECORD_WRITES.lock().unwrap(), 1, "resuming from the record does not rewrite it");
    // ...and the next boundary at +140 s lands on its frame.
    let log = run(126_000, 142_000);
    assert!(log.iter().any(|l| l.starts_with("[loop] boundary id=1 idx=1 late_ms=0")), "{log:?}");

    // -- stop: the record goes; deleting the running loop stops it too ---------------------
    control(pb::LoopAction::Stop, 0, None, 142_000);
    poll(142_500);
    assert!(RECORD.lock().unwrap().is_none());
    assert_eq!(*RECORD_WRITES.lock().unwrap(), 2);
    control(pb::LoopAction::Play, 2, None, 143_000);
    poll(143_000);
    assert!(RECORD.lock().unwrap().is_some());
    let st = arm(CMsg::DeleteLoop(pb::DeleteLoop { id: 2, all: false }), 143_500);
    assert!(st.now().is_none());
    assert!(!LOOPS.lock().unwrap().as_ref().unwrap().contains_key(&1));

    // -- main.cpp's answer when it gets no buffer: an error the app has words for ----------
    let mut out = vec![0u8; 256];
    let n = unsafe { lm_loop_no_memory(out.as_mut_ptr(), out.len()) };
    match decode(&out[..n as usize]) {
        Some(SMsg::Error(e)) => assert_eq!(e.code.as_str(), "no_memory"),
        _ => panic!("not an error reply"),
    }
}

// -- the clock corrected under a planned boundary ----------------------------------------

/// The app or a time server sets the clock: UTC is `unix_ms` at device ms `at`.
fn set_clock(unix_ms: i64, err_ms: u32, at: i64) {
    let mut wc = pb::SetWallClock { unix_ms, err_ms, r#pushed_by: pb::WallClockPusher::App, ..Default::default() };
    wc.set_at_device_ms(at);
    handle_frame(&encode(CMsg::SetWallClock(wc)), at);
}

/// A lamp restarted in a loop of red, green, blue (20 s each, anchored at T0): device ms 0
/// is T0 + `t0_ms`, and the clock it carried over the restart reads `behind_ms` less.
/// Returns after its first second.
fn restarted(t0_ms: i64, behind_ms: i64) {
    *FS.lock().unwrap() = Some(HashMap::new());
    *LOOPS.lock().unwrap() = Some(HashMap::new());
    unsafe {
        lm_clock_test_reset();
        lm_clock_test_set_mono_us(0);
    }
    lm_player_init(16);
    unsafe { lm_loop_test_reset() };
    unsafe { lm_sched_apply(1 << 40) }; // nothing of the last test waits
    lm_player_init(16);
    unsafe { lm_fxs_set_store(Some(fs_read), Some(fs_write), Some(fs_remove)) };
    store("red", RED, true);
    store("green", GREEN, false);
    store("blue", BLUE, false);
    set_loop(a_loop(1, "l", &[entry("red", 20, 0), entry("green", 20, 0), entry("blue", 20, 0)]), false, 0, 0);
    // What the lamp carries: its time just before the restart.
    set_clock(T0_MS + t0_ms - behind_ms, 5, 0);
    let mut carry = [0u8; 28];
    unsafe {
        lm_clock_save(carry.as_mut_ptr());
        lm_clock_test_reset();
        lm_clock_test_set_mono_us(0);
        assert!(lm_clock_boot(carry.as_ptr(), true, core::ptr::null(), 0));
    }
    let mut rec = [0u8; RECORD_LEN];
    rec[..5].copy_from_slice(b"LR\x01\x01\x02");
    rec[8..].copy_from_slice(&T0_MS.to_le_bytes());
    assert!(unsafe { lm_loop_boot_run(rec.as_ptr(), rec.len()) });
    run(0, 1000);
}

/// Frames every 8 ms and the loop task 4 ms after each, over [from, to): the boundaries
/// that showed, as (entry, device ms), and the log.
fn watch(from: i64, to: i64) -> (Vec<(u8, i64)>, Vec<String>) {
    let (mut at, mut log) = (Vec::new(), Vec::new());
    let mut t = from;
    while t < to {
        frame(t);
        for l in poll(t + 4) {
            if let Some(r) = l.strip_prefix("[loop] boundary id=1 idx=") {
                at.push((r[..1].parse().unwrap(), t));
            }
            log.push(l);
        }
        t += 8;
    }
    (at, log)
}

/// `at` is on or right after `want` (the first frame from there).
fn on_time(at: i64, want: i64) -> bool {
    (want..want + 12).contains(&at)
}

#[test]
fn a_planned_boundary_moves_with_the_clock() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // Red shows from T0, green from +20 s, blue from +40 s. Device 0 is +10 s: green is due
    // at device 10 000. The carried clock is up to a second off either way, and is put right
    // before the boundary is planned (2 s ahead of it), after, and just before it is due.
    for behind in [900, 300, -300, -900] {
        for fix_at in [5_000, 8_000, 8_504, 9_000, 9_096, 9_400, 9_992] {
            restarted(10_000, behind);
            let due_uncorrected = 10_000 + behind;
            if due_uncorrected <= fix_at {
                continue; // shown before the correction: the next test
            }
            let (mut at, mut log) = watch(1_000, fix_at);
            set_clock(T0_MS + 10_000 + fix_at, 5, fix_at);
            let (a, l) = watch(fix_at, 33_000);
            at.extend(a);
            log.extend(l);
            let what = format!("behind {behind} ms, corrected at {fix_at}: {at:?} {log:?}");
            assert_eq!(at.iter().map(|x| x.0).collect::<Vec<_>>(), [1, 2], "each once: {what}");
            assert!(on_time(at[0].1, 10_000), "{what}");
            assert!(on_time(at[1].1, 30_000), "{what}");
        }
    }
}

#[test]
fn a_boundary_shown_too_early_or_missed_is_not_repeated() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // The carried clock is ahead: green shows at 9 100, the clock goes back at 9 504. It
    // stays (no second glide), and blue is on time.
    restarted(10_000, -900);
    let (at, _) = watch(1_000, 9_504);
    assert!(at.len() == 1 && on_time(at[0].1, 9_100), "{at:?}");
    set_clock(T0_MS + 19_504, 5, 9_504);
    let (at, log) = watch(9_504, 33_000);
    assert_eq!(at.iter().map(|x| x.0).collect::<Vec<_>>(), [2], "{at:?} {log:?}");
    assert!(on_time(at[0].1, 30_000), "{at:?}");
    // Behind, and corrected 0.5 s after the instant went by: shown at once, once.
    restarted(10_000, 900);
    watch(1_000, 10_504);
    set_clock(T0_MS + 20_504, 5, 10_504);
    let (at, log) = watch(10_504, 33_000);
    assert_eq!(at.iter().map(|x| x.0).collect::<Vec<_>>(), [1, 2], "{at:?} {log:?}");
    assert!(on_time(at[0].1, 10_504), "{at:?}");
    assert!(on_time(at[1].1, 30_000), "{at:?}");
}

#[test]
fn several_corrections_in_a_row() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // Green is planned for 10 900 (0.9 s behind), then the clock is put 0.5 s fast,
    // 1.1 s slow, and right.
    restarted(10_000, 900);
    let (mut at, mut log) = watch(1_000, 9_000);
    for (t, off, err, until) in [(9_000, 500, 400, 9_104), (9_104, -1_100, 60, 9_208), (9_208, 0, 5, 33_000)] {
        set_clock(T0_MS + 10_000 + t + off, err, t);
        let (a, l) = watch(t, until);
        at.extend(a);
        log.extend(l);
    }
    assert_eq!(log.iter().filter(|l| l.starts_with("[loop] move id=1 idx=1")).count(), 3, "{log:?}");
    assert_eq!(at.iter().map(|x| x.0).collect::<Vec<_>>(), [1, 2], "{at:?} {log:?}");
    assert!(on_time(at[0].1, 10_000) && on_time(at[1].1, 30_000), "{at:?} {log:?}");
}

#[test]
fn a_restarted_run_leaves_no_second_boundary_queued() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // Green is planned for 10 900 (0.9 s behind). The loop is stopped and started again at
    // the same anchor, or paused and resumed, and plans green anew; then the clock is put right.
    for (off, on) in [
        (pb::LoopAction::Stop, pb::LoopAction::Play),
        (pb::LoopAction::Pause, pb::LoopAction::Resume),
    ] {
        restarted(10_000, 900);
        watch(1_000, 9_096);
        control(off, 1, None, 9_096);
        watch(9_096, 9_200);
        control(on, 1, (on == pb::LoopAction::Play).then_some(T0_MS), 9_200);
        let (mut at, mut log) = watch(9_200, 9_704);
        set_clock(T0_MS + 19_704, 5, 9_704);
        let (a, l) = watch(9_704, 33_000);
        at.extend(a);
        log.extend(l);
        let next: Vec<_> = at.iter().filter(|x| x.0 != 0).collect();
        assert_eq!(next.iter().map(|x| x.0).collect::<Vec<_>>(), [1, 2], "{at:?} {log:?}");
        assert!(on_time(next[0].1, 10_000) && on_time(next[1].1, 30_000), "{at:?} {log:?}");
    }
}

#[test]
fn a_small_correction_moves_nothing() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // 12 ms (under a frame and a half) right after the restart, then a routine 300 ms one,
    // which the clock works off over minutes: the planned change stays on its frame.
    restarted(10_000, 12);
    watch(1_000, 9_000);
    set_clock(T0_MS + 19_000, 200, 9_000);
    let (_, l1) = watch(9_000, 9_200);
    set_clock(T0_MS + 19_200 + 300, 5, 9_200);
    let (at, l2) = watch(9_200, 12_000);
    assert!(!l1.iter().chain(&l2).any(|l| l.contains("move") || l.contains("withdraw")), "{l1:?} {l2:?}");
    assert!(at.len() == 1 && (10_000..10_024).contains(&at[0].1), "{at:?}");
}

#[test]
fn a_correction_out_of_reach_plans_anew() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // The clock was 30 s behind: green (planned) is over, blue is on. The lamp goes to
    // blue at once; green never shows.
    restarted(20_000, 11_000);
    let (at, _) = watch(1_000, 9_504);
    assert!(at.is_empty(), "{at:?}");
    set_clock(T0_MS + 45_000, 5, 9_504);
    let (at, log) = watch(9_504, 11_504);
    assert_eq!(at.iter().map(|x| x.0).collect::<Vec<_>>(), [2], "{at:?} {log:?}");
    assert!(log.iter().any(|l| l == "[loop] withdraw id=1 idx=1"), "{log:?}");
    assert_eq!(now_state(11_504).effect_id.as_str(), "blue");
    // Back by 12 s with green planned: red stays on, and green comes at its new time.
    restarted(10_000, 0);
    watch(1_000, 9_000);
    set_clock(T0_MS + 7_000, 1, 9_000);
    assert_eq!(watch(9_000, 9_104).0, []);
    assert_eq!(now_state(9_104).effect_id.as_str(), "red");
    let (at, log) = watch(9_104, 23_000);
    assert_eq!(at.iter().map(|x| x.0).collect::<Vec<_>>(), [1], "{at:?} {log:?}");
    assert!(on_time(at[0].1, 22_000), "{at:?} {log:?}");
    // Back by 12 s right after green came on: red again, then green at its new time.
    restarted(10_000, 0);
    watch(1_000, 11_504);
    set_clock(T0_MS + 9_504, 1, 11_504);
    let (at, log) = watch(11_504, 23_000);
    assert_eq!(at.iter().map(|x| x.0).collect::<Vec<_>>(), [0, 1], "{at:?} {log:?}");
    assert!(on_time(at[1].1, 22_000), "{at:?} {log:?}");
}

/// A mesh member restarted like [`restarted`] whose mesh time comes at `link_at`, and is put
/// right by `fix_ms` at `fix_at`; `mesh_us` is its mesh time at device 0. Returns the show
/// frame (on the mesh's grid) green came on.
fn member(behind: i64, link_at: i64, mesh_us: i64, fix_at: i64, fix_ms: i64) -> i64 {
    const PERIOD_US: i64 = 12_500;
    let epoch = 5_000_000;
    restarted(10_000, behind);
    let mut shown = None;
    let mut t = 1_000;
    while t < 14_000 {
        if t >= link_at {
            let off = if t >= fix_at { fix_ms } else { 0 };
            let wall0 = (T0_MS + 10_000 + off) * 1000;
            unsafe { lm_clock_test_set_mono_us(t * 1000) };
            unsafe { lm_clock_mesh(wall0, wall0 - mesh_us, epoch, 2_000, 1 + u32::from(t >= fix_at), 7, false) };
        }
        let (at, log) = watch(t, t + 8);
        if let Some(a) = at.first() {
            assert!(shown.is_none(), "twice: {log:?}");
            // The grid frame this pass renders: the nearest.
            shown = Some((a.1 * 1000 + mesh_us - epoch + PERIOD_US / 2).div_euclid(PERIOD_US));
        }
        t += 8;
    }
    shown.expect("green came on")
}

#[test]
fn mesh_members_stay_on_the_same_frame() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const LATER: i64 = 1 << 40;
    // One that was on the mesh all along, and ones whose mesh time comes after the boundary
    // was planned on the time they carried over a restart (up to 0.9 s off, or a hair).
    let k = member(0, 1_000, 20_000_000, LATER, 0);
    for (behind, link_at) in [(900, 9_000), (-600, 9_000), (300, 9_600), (9, 9_000), (0, 9_800)] {
        let m = member(behind, link_at, 20_000_000, LATER, 0);
        assert!((m - k).abs() <= 1, "behind {behind}, mesh time at {link_at}: frame {m}, not {k}");
    }
    // The mesh's own time corrected by 0.7 s either way, and another member boots later (its
    // device clock reads something else): the same frame.
    for fix in [700, -700] {
        let a = member(0, 1_000, 20_000_000, 8_800, fix);
        let b = member(0, 1_000, 20_003_000, 8_904, fix);
        assert!((a - b).abs() <= 1, "corrected by {fix}: frames {a} and {b}");
        assert!((a - (k - fix * 2 / 25)).abs() <= 1, "corrected by {fix}: frame {a}, before {k}");
    }
}
