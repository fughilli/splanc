//! A lamp keeps what it has stored across an update: today's code starts on the files the
//! published 1.19.5 wrote (testdata/release_files/1.19.5) and still has the map, the wiring,
//! the groups, the effect with its settings, the saved looks, the stored effects, the
//! schedule, the loops with the run in progress, the room pose, the power settings and the
//! kiosk. And whatever a damaged one of them holds, the start goes on (map.pb and fx.pb:
//! damaged_files.rs).
//!
//! `write_the_files` plays the app and main.cpp's file handling and leaves the files in
//! TEST_UNDECLARED_OUTPUTS_DIR. For a new release's set, copy this file into a checkout of its
//! tag, run that target there and add the directory. All values are made up.
//!
//! Each target runs one of the tests: the FFI state is process-global.

use std::collections::BTreeMap;
use std::ffi::c_void;
use std::sync::Mutex;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::{lm_clock_test_set_mono_us, lm_clock_tick};
use ledmapper_player_ffi::effect_store::lm_fxs_set_store;
use ledmapper_player_ffi::loop_ffi::{
    lm_loop_boot_run, lm_loop_boot_slot, lm_loop_file_for, lm_loop_file_slot, lm_loop_handle, lm_loop_run_record,
    lm_loop_start, lm_loop_tick, RECORD_LEN, TICK_NEED_FILE, TICK_RECORD,
};
use ledmapper_player_ffi::sched_ffi::{lm_sched_boot, lm_sched_handle, FILE_CAP};
use ledmapper_player_ffi::{
    lm_decode_upload_stream, lm_envelope_arm, lm_fx_active, lm_fx_shade, lm_fx_update, lm_groups_hash,
    lm_groups_stored, lm_kp_set_store, lm_map_led, lm_map_len, lm_player_handle, lm_player_init, lm_player_replay,
    lm_power_cfg_record, lm_power_seed,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

extern "C" {
    fn lm_kiosk_gate(src: u8, data: *const u8, len: usize, now_ms: u32, out: *mut u8, cap: usize) -> i32;
    fn lm_kiosk_seed(rec: *const u8, len: usize) -> bool;
    fn lm_kiosk_record(rec: *mut u8) -> usize;
    fn lm_kiosk_encode_attract(which: u32, out: *mut u8, cap: usize) -> i32;
}

const LEDS: u32 = 24;
/// Wednesday 2026-11-25 07:00:00Z.
const T0_MS: i64 = 1_795_590_000_000;
const EFFECT: &str = "uniform float level : 0..1 = 1.0;\nuniform vec3 tint : color = 1.0, 0.0, 0.0;\n\
                      vec3 shade(Led led) { return tint * level * led.pos.x; }";
const GREEN: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }";
const BLUE: &str = "void update() {}\nvec3 shade(Led led) { return vec3(0.0, 0.0, 1.0); }";

// --- /lfs ------------------------------------------------------------------------------------

/// The lamp's files by name, as in /lfs.
static FS: Mutex<BTreeMap<String, Vec<u8>>> = Mutex::new(BTreeMap::new());

fn put(name: &str, bytes: &[u8]) {
    FS.lock().unwrap().insert(name.into(), bytes.to_vec());
}

fn get(name: &str) -> Vec<u8> {
    FS.lock().unwrap().get(name).cloned().unwrap_or_default()
}

unsafe fn name_of(p: *const u8, n: usize) -> String {
    String::from_utf8(std::slice::from_raw_parts(p, n).to_vec()).unwrap()
}

/// main.cpp kp_fs_read: the file's first `cap` bytes.
unsafe extern "C" fn fs_read(name: *const u8, nl: usize, buf: *mut u8, cap: usize) -> i32 {
    let v = get(&name_of(name, nl));
    if v.is_empty() {
        return -1;
    }
    let n = v.len().min(cap);
    std::ptr::copy_nonoverlapping(v.as_ptr(), buf, n);
    n as i32
}

unsafe extern "C" fn kp_write(name: *const u8, nl: usize, buf: *const u8, len: usize) -> bool {
    put(&name_of(name, nl), std::slice::from_raw_parts(buf, len));
    true
}

unsafe extern "C" fn fxs_write(name: *const u8, nl: usize, a: *const u8, al: usize, b: *const u8, bl: usize) -> i32 {
    let mut v = std::slice::from_raw_parts(a, al).to_vec();
    v.extend_from_slice(std::slice::from_raw_parts(b, bl));
    put(&name_of(name, nl), &v);
    0
}

unsafe extern "C" fn fs_remove(name: *const u8, nl: usize) {
    FS.lock().unwrap().remove(&name_of(name, nl));
}

// --- messages --------------------------------------------------------------------------------

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 131072>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(field: u32, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    varint(&mut out, u64::from(field << 3 | 2));
    varint(&mut out, body.len() as u64);
    out.extend_from_slice(body);
    out
}

/// submit_effect{id, fxb} and `flags` (field, value); the fxb is capped in the host type.
fn submit(id: &str, src: &str, flags: &[(u8, u8)]) -> Vec<u8> {
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &ledmapper_fx_compiler::compile(src).expect("compiles").fxb));
    for (f, v) in flags {
        body.extend([f << 3, *v]);
    }
    len_field(21, &body)
}

fn reply(out: &[u8]) -> SMsg {
    let mut r = pb::ServerMessage::default();
    r.decode_from_bytes(out).expect("reply decodes");
    r.r#msg.expect("a reply")
}

/// A message from the app over wss at `now` ms; what the lamp answers.
fn send(frame: &[u8], now: i64) -> SMsg {
    reply(&send_raw(frame, now))
}

fn send_raw(frame: &[u8], now: i64) -> Vec<u8> {
    let mut out = vec![0u8; 8192];
    unsafe {
        lm_clock_test_set_mono_us(now * 1000);
        assert_eq!(lm_kiosk_gate(1, frame.as_ptr(), frame.len(), now as u32, out.as_mut_ptr(), out.len()), 0);
        let n = lm_player_handle(frame.as_ptr(), frame.len(), now, now, out.as_mut_ptr(), out.len());
        assert!(n > 0, "handle returned {n}");
        out.truncate(n as usize);
    }
    out
}

/// As [`send`], for a message whose frame main.cpp keeps as it came.
fn send_kept(file: &str, frame: &[u8]) {
    let r = send(frame, 1000);
    assert!(!matches!(r, SMsg::Error(_)), "{file}: {r:?}");
    put(file, frame);
}

/// A schedule arm with its file (main.cpp schedule_message).
fn sched(msg: CMsg) -> pb::ScheduleState {
    match reply(&sched_raw(msg)) {
        SMsg::ScheduleState(s) => s,
        other => panic!("schedule_state expected, got {other:?}"),
    }
}

fn sched_raw(msg: CMsg) -> Vec<u8> {
    let (frame, file) = (encode(msg), get("sched.pb"));
    let (mut next, mut nlen, mut out) = (vec![0u8; FILE_CAP], 0usize, vec![0u8; 4096]);
    let n = unsafe {
        lm_sched_handle(
            frame.as_ptr(), frame.len(), file.as_ptr(), file.len(), next.as_mut_ptr(), next.len(), &mut nlen,
            out.as_mut_ptr(), out.len(),
        )
    };
    assert!(n > 0, "lm_sched_handle returned {n}");
    if nlen != usize::MAX {
        put("sched.pb", &next[..nlen]);
    }
    out.truncate(n as usize);
    out
}

/// A loop arm with the file it names (main.cpp loop_message).
fn loops(msg: CMsg, now: i64) -> pb::LoopState {
    let frame = encode(msg);
    let slot = unsafe {
        lm_clock_test_set_mono_us(now * 1000);
        lm_loop_file_for(frame.as_ptr(), frame.len())
    };
    let file = get(&format!("loop.{slot}"));
    let (mut next, mut out) = (vec![0u8; 4096], vec![0u8; 4096]);
    let (mut nlen, mut wslot, mut rm) = (0usize, 0i32, 0u32);
    let n = unsafe {
        lm_loop_handle(
            frame.as_ptr(), frame.len(), file.as_ptr(), file.len(), next.as_mut_ptr(), next.len(), &mut nlen, &mut wslot,
            &mut rm, now, out.as_mut_ptr(), out.len(),
        )
    };
    assert!(n > 0, "lm_loop_handle returned {n}");
    if nlen != usize::MAX && wslot >= 0 {
        put(&format!("loop.{wslot}"), &next[..nlen]);
    }
    match reply(&out[..n as usize]) {
        SMsg::LoopState(s) => s,
        other => panic!("loop_state expected, got {other:?}"),
    }
}

/// main.cpp poll_loop as far as the run record.
fn poll_loop(now: i64) {
    unsafe {
        lm_clock_test_set_mono_us(now * 1000);
        lm_clock_tick(core::ptr::null_mut());
        let bits = lm_loop_tick(now, true, true);
        if bits & TICK_NEED_FILE != 0 {
            let file = get(&format!("loop.{}", lm_loop_file_slot()));
            lm_loop_start(file.as_ptr(), file.len(), now);
        }
        if bits & TICK_RECORD != 0 {
            let mut rec = [0u8; RECORD_LEN];
            if lm_loop_run_record(rec.as_mut_ptr()) > 0 {
                put("loop_run.pb", &rec);
            }
        }
    }
}

fn set_clock(now: i64) {
    let mut wc = pb::SetWallClock { unix_ms: T0_MS + now, err_ms: 5, r#pushed_by: pb::WallClockPusher::App, ..Default::default() };
    wc.set_at_device_ms(now);
    send(&encode(CMsg::SetWallClock(wc)), now);
}

fn start() {
    lm_player_init(LEDS);
    unsafe {
        lm_kp_set_store(Some(fs_read), Some(kp_write), Some(fs_remove));
        lm_fxs_set_store(Some(fs_read), Some(fxs_write), Some(fs_remove));
    }
}

// --- the writer ------------------------------------------------------------------------------

fn at(i: u32) -> [f64; 3] {
    [f64::from(i) / f64::from(LEDS - 1), 0.1 * f64::from(i % 3), 0.0]
}

fn map() -> CMsg {
    let mut m = Box::new(pb::OutputMap { r#led_count: LEDS as i32, ..Default::default() });
    m.r#map_id = "m-kept".parse().unwrap();
    for i in 0..LEDS {
        let mut led = pb::LedEntry { r#id: i as i32, ..Default::default() };
        led.r#xyz.extend_from_slice(&at(i)).unwrap();
        m.r#leds.push(led).unwrap();
    }
    let mut s = pb::SubmitMap::default();
    s.set_map(*m);
    CMsg::SubmitMap(s)
}

fn wiring() -> CMsg {
    let mut t = pb::Topology { r#map_id: "m-kept".parse().unwrap(), ..Default::default() };
    for (id, i) in [(0, 0), (1, LEDS - 1)] {
        let mut b = pb::BranchPoint { r#id: id, ..Default::default() };
        b.r#xyz.extend_from_slice(&at(i)).unwrap();
        t.r#branch_points.push(b).unwrap();
    }
    let mut seg = pb::TopologySegment { r#id: 0, r#a: 0, r#b: 1, r#length: 1.0, ..Default::default() };
    for i in [0, LEDS - 1] {
        let mut p = pb::Vec3::default();
        p.r#v.extend_from_slice(&at(i)).unwrap();
        seg.r#polyline.push(p).unwrap();
    }
    t.r#segments.push(seg).unwrap();
    for i in 0..LEDS {
        t.r#associations
            .push(pb::LedAssociation { r#led_id: i as i32, r#segment_id: 0, r#foot_arclength: at(i)[0], ..Default::default() })
            .unwrap();
    }
    let mut s = pb::SubmitTopology::default();
    s.set_topology(t);
    CMsg::SubmitTopology(s)
}

/// submit_groups{groups{map id, "left" = LEDs 0-11, "right.top" = 12-23}}.
fn groups() -> Vec<u8> {
    let mut b = len_field(1, b"m-kept");
    for (path, ranges) in [("left", [0u8, 12]), ("right.top", [12, 12])] {
        let mut g = len_field(1, path.as_bytes());
        g.extend(len_field(2, &ranges));
        b.extend(len_field(2, &g));
    }
    len_field(143, &len_field(1, &b))
}

fn uniforms(level: f32, tint: [f32; 3]) -> CMsg {
    let mut m = pb::SetUniforms::default();
    for (slot, v) in [(0, &[level][..]), (1, &tint[..])] {
        let mut u = pb::UniformValue { r#slot: slot, ..Default::default() };
        u.r#value.extend_from_slice(v).unwrap();
        m.r#values.push(u).unwrap();
    }
    CMsg::SetUniforms(m)
}

fn rule(id: u32, minute: u32, action: pb::ScheduleRule_::Action) -> pb::ScheduleRule {
    pb::ScheduleRule { id, minute_of_day: minute, action: Some(action), ..Default::default() }
}

#[test]
fn write_the_files() {
    use pb::ScheduleRule_::Action as A;
    let dir = std::path::PathBuf::from(std::env::var("TEST_UNDECLARED_OUTPUTS_DIR").expect("run by bazel"));
    start();
    unsafe { lm_power_seed(core::ptr::null(), 0, -1, false, false) };
    set_clock(1000);

    send_kept("map.pb", &encode(map()));
    send_kept("topo.pb", &encode(wiring()));
    send_kept("groups.pb", &groups());
    send_kept("fx.pb", &submit("fx-kept", EFFECT, &[(3, 1)]));
    // The saved look first: a green one, then the settings the lamp is left at.
    send(&encode(uniforms(0.25, [0.0, 1.0, 0.0])), 1000);
    let mut k = pb::SaveKeypoint::default();
    k.r#name = "calm".parse().unwrap();
    assert!(!matches!(send(&encode(CMsg::SaveKeypoint(k)), 1000), SMsg::Error(_)));
    send_kept("fx_sel.pb", &encode(uniforms(0.5, [0.0, 0.0, 1.0])));
    for (id, src) in [("green", GREEN), ("blue", BLUE)] {
        assert!(matches!(send(&submit(id, src, &[(5, 1)]), 1000), SMsg::ResultReady(_)));
    }

    let mut p = pb::FixturePose { r#room: "den".parse().unwrap(), r#scale: 1.0, ..Default::default() };
    p.r#translation.extend_from_slice(&[1.0, 2.0, 3.0]).unwrap();
    p.r#rotation.extend_from_slice(&[0.0, 0.0, 0.0, 1.0]).unwrap();
    let mut m = pb::SetFixturePose::default();
    m.set_pose(p);
    send_kept("pose.pb", &encode(CMsg::SetFixturePose(m)));

    // Power: boots dark, a 700 ms fade on, a touch trigger; the record is power.cfg.
    let mut c = pb::SetPowerConfig::default();
    c.set_boot(2);
    c.set_on_transition(pb::PowerTransition { r#style: 0, r#duration_ms: 700, ..Default::default() });
    c.set_toggle_trigger("touch_tap".parse().unwrap());
    assert!(matches!(send(&encode(CMsg::SetPowerConfig(c)), 1000), SMsg::PowerState(_)));
    let mut rec = [0u8; 576];
    let n = unsafe { lm_power_cfg_record(rec.as_mut_ptr(), rec.len()) };
    assert!(n > 0);
    put("power.cfg", &rec[..n as usize]);

    let mut s = pb::SetSchedule::default();
    let mut dim = pb::ScheduleBrightness::default();
    (dim.level, dim.ramp_ms) = (0.5, 1000);
    s.rules.push(rule(1, 420, A::Brightness(dim))).unwrap();
    let mut fx = pb::ScheduleEffect::default();
    (fx.effect_id, fx.crossfade_ms) = ("green".parse().unwrap(), 2000);
    s.rules.push(rule(2, 1200, A::Effect(fx))).unwrap();
    s.rules.push(pb::ScheduleRule { days_mask: 0b11, label: "bed".parse().unwrap(), ..rule(3, 1380, A::Power(Default::default())) }).unwrap();
    assert_eq!(sched(CMsg::SetSchedule(s)).count, 3);

    let mut l = pb::Loop { id: 7, name: "evening".parse().unwrap(), crossfade_ms: 1000, ..Default::default() };
    for (id, secs) in [("green", 20), ("blue", 40)] {
        l.entries.push(pb::LoopEntry { effect_id: id.parse().unwrap(), duration_s: secs, ..Default::default() }).unwrap();
    }
    let mut m = pb::SetLoop::default();
    m.set_loop(l);
    assert_eq!(loops(CMsg::SetLoop(m), 1000).result, pb::LoopResult::Ok);
    let mut play = pb::LoopControl { action: pb::LoopAction::Play, loop_id: 7, ..Default::default() };
    play.set_anchor_unix_ms(T0_MS);
    assert_eq!(loops(CMsg::LoopControl(play), 1000).result, pb::LoopResult::Ok);
    poll_loop(1100);
    assert!(!get("loop_run.pb").is_empty(), "the run is recorded");

    // Last, as it locks the lamp: the kiosk, showing what plays now.
    let mut k = pb::SetKioskConfig::default();
    k.set_enabled(true);
    k.set_idle_timeout_s(90);
    k.set_owner_secret("made-up".parse().unwrap());
    assert!(matches!(send(&encode(CMsg::SetKioskConfig(k)), 1200), SMsg::KioskStatus(_)));
    let mut buf = vec![0u8; 16384];
    for (which, name) in [(0, "kiosk_fx.pb"), (1, "kiosk_un.pb")] {
        let n = unsafe { lm_kiosk_encode_attract(which, buf.as_mut_ptr(), buf.len()) };
        assert!(n > 0, "{name}: {n}");
        put(name, &buf[..n as usize]);
    }
    let n = unsafe { lm_kiosk_record(buf.as_mut_ptr()) };
    put("kiosk.cfg", &buf[..n]);

    for (name, bytes) in FS.lock().unwrap().iter() {
        std::fs::write(dir.join(name), bytes).unwrap();
        println!("{name}: {} B", bytes.len());
    }
}

// --- the start on them -----------------------------------------------------------------------

struct File {
    bytes: Vec<u8>,
    at: usize,
}

extern "C" fn refill(ctx: *mut c_void, buf: *mut u8, cap: usize) -> usize {
    // SAFETY: ctx is the File in `replay`; buf has cap writable bytes.
    unsafe {
        let f = &mut *(ctx as *mut File);
        let n = cap.min(f.bytes.len() - f.at);
        core::ptr::copy_nonoverlapping(f.bytes[f.at..].as_ptr(), buf, n);
        f.at += n;
        n
    }
}

extern "C" fn rewind(ctx: *mut c_void) {
    // SAFETY: as refill.
    unsafe { (*(ctx as *mut File)).at = 0 };
}

/// main.cpp fs_replay. (fx_sel.pb of 1.19.5 has no tag: fx_sel_tag_test covers that it is
/// replayed as it is.) True: the lamp took it.
fn replay(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    let mut out = vec![0u8; 8192];
    let n = unsafe {
        let arm = lm_envelope_arm(bytes.as_ptr(), bytes.len().min(8));
        if arm == 13 || arm == 16 {
            let mut f = File { bytes: bytes.to_vec(), at: 0 };
            let ctx = &mut f as *mut File as *mut c_void;
            lm_decode_upload_stream(arm, refill, rewind, ctx, bytes.len(), out.as_mut_ptr(), out.len())
        } else {
            lm_player_replay(bytes.as_ptr(), bytes.len(), 1000, out.as_mut_ptr(), out.len())
        }
    };
    n > 0 && !matches!(reply(&out[..n as usize]), SMsg::Error(_))
}

const REPLAYED: [&str; 6] = ["map.pb", "topo.pb", "groups.pb", "fx.pb", "fx_sel.pb", "pose.pb"];

/// main.cpp's start as far as the files go, without the kiosk: the replayed ones, then the
/// power settings, the schedule and the loops. Returns (rules, a loop run resumes).
fn boot() -> (u32, bool) {
    for f in REPLAYED {
        replay(&get(f));
    }
    let (power, rules, run) = (get("power.cfg"), get("sched.pb"), get("loop_run.pb"));
    unsafe {
        lm_power_seed(power.as_ptr(), power.len(), 1, false, false);
        let n = lm_sched_boot(rules.as_ptr(), rules.len(), core::ptr::null(), 0);
        for i in 0..4 {
            let l = get(&format!("loop.{i}"));
            lm_loop_boot_slot(i, if l.is_empty() { core::ptr::null() } else { l.as_ptr() }, l.len());
        }
        (n, lm_loop_boot_run(run.as_ptr(), run.len()))
    }
}

/// LED `i`'s colour at its stored place.
fn colour(i: u32) -> [u8; 3] {
    let (mut id, mut p, mut rgb) = (0u32, [0f32; 3], [0u8; 3]);
    unsafe {
        assert!(lm_map_led(i, &mut id, p.as_mut_ptr()), "LED {i} has a place");
        assert!(p.iter().zip(at(i)).all(|(a, b)| (f64::from(*a) - b).abs() < 1e-3), "LED {i} at {p:?}");
        assert!(lm_fx_update(0.0, 0.033, 0, LEDS));
        assert!(lm_fx_shade(i, p[0], p[1], p[2], rgb.as_mut_ptr()));
    }
    rgb
}

fn load_files() {
    let one = std::path::PathBuf::from(std::env::var("RELEASE_FILE").expect("RELEASE_FILE"));
    for e in std::fs::read_dir(one.parent().unwrap()).unwrap() {
        let p = e.unwrap().path();
        put(p.file_name().unwrap().to_str().unwrap(), &std::fs::read(&p).unwrap());
    }
}

#[test]
fn a_start_on_the_files_keeps_everything() {
    load_files();
    start();
    for f in REPLAYED {
        assert!(replay(&get(f)), "{f} was refused");
    }
    assert_eq!(boot(), (3, true), "(rules, the loop run resumes)");

    // The map, the wiring, the groups.
    assert_eq!(unsafe { lm_map_len() }, LEDS);
    let SMsg::StoredMapChunk(c) = send(&encode(CMsg::GetStoredMap(pb::GetStoredMap { r#offset: 0, r#max_len: 512, ..Default::default() })), 1000)
    else {
        panic!("stored_map_chunk")
    };
    assert!(c.r#has_topology && c.r#has_groups);
    assert!(unsafe { lm_groups_stored() });
    assert_ne!(unsafe { lm_groups_hash() }, 0);

    // The effect, at the settings it was left at (blue, half), over the stored places.
    assert!(unsafe { lm_fx_active() });
    assert_eq!(colour(0), [0, 0, 0]);
    let last = colour(LEDS - 1);
    assert!(last[0] == 0 && last[1] == 0 && last[2].abs_diff(128) <= 2, "{last:?}");
    let SMsg::EffectList(l) = send(&encode(CMsg::ListEffects(Default::default())), 1000) else { panic!("effect_list") };
    assert!(l.r#effects.iter().any(|e| e.r#deck == 0 && e.r#active && e.r#effect_id.as_str() == "fx-kept"));
    // The saved look, and it still loads (green, a quarter).
    let SMsg::KeypointList(l) = send(&encode(CMsg::ListKeypoints(Default::default())), 1000) else { panic!("keypoint_list") };
    assert_eq!(l.r#keypoints.iter().map(|k| (k.r#name.as_str(), k.r#stale)).collect::<Vec<_>>(), [("calm", false)]);
    let mut b = pb::BlendKeypoints::default();
    let mut w = pb::KeypointWeight { r#weight: 1.0, ..Default::default() };
    w.r#name = "calm".parse().unwrap();
    b.r#weights.push(w).unwrap();
    send(&encode(CMsg::BlendKeypoints(b)), 1000);
    let last = colour(LEDS - 1);
    assert!(last[0] == 0 && last[1].abs_diff(64) <= 2 && last[2] == 0, "{last:?}");
    // The stored effects.
    let SMsg::StoredEffectList(l) = send(&encode(CMsg::ListStoredEffects(Default::default())), 1000) else {
        panic!("stored_effect_list")
    };
    let mut ids: Vec<_> = l.r#effects.iter().map(|e| e.r#effect_id.as_str()).collect();
    ids.sort_unstable();
    assert_eq!(ids, ["blue", "green"]);

    // The pose (welcome echoes it).
    let SMsg::Welcome(w) = send(&encode(CMsg::Hello(Default::default())), 1000) else { panic!("welcome") };
    let p = w.pose().expect("a pose");
    assert_eq!((p.r#room.as_str(), &p.r#translation[..]), ("den", &[1.0, 2.0, 3.0][..]));

    // The power settings (boot = 2: starts dark).
    let SMsg::PowerState(p) = send(&encode(CMsg::GetPower(Default::default())), 1000) else { panic!("power_state") };
    assert_eq!((p.r#on, p.r#boot, p.r#toggle_trigger.as_str()), (false, 2, "touch_tap"));
    assert_eq!(p.on_transition().map(|t| t.r#duration_ms), Some(700));

    // The rules, as they were set.
    let s = sched(CMsg::GetSchedule(Default::default()));
    let rules: Vec<_> = s.rules.iter().map(|r| (r.id, r.minute_of_day, r.days_mask, r.label.as_str())).collect();
    assert_eq!(rules, [(1, 420, 0, ""), (2, 1200, 0, ""), (3, 1380, 0b11, "bed")]);
    use pb::ScheduleRule_::Action as A;
    assert!(matches!(&s.rules[0].action, Some(A::Brightness(b)) if b.level == 0.5 && b.ramp_ms == 1000));
    assert!(matches!(&s.rules[1].action, Some(A::Effect(e)) if e.effect_id.as_str() == "green"));
    assert!(matches!(&s.rules[2].action, Some(A::Power(p)) if !p.on));

    // The loop, and the run in step again: 70 s after the anchor is 10 s into round 2.
    set_clock(70_000);
    poll_loop(70_100);
    let s = loops(CMsg::GetLoops(pb::GetLoops { loop_id: 7, ..Default::default() }), 70_200);
    assert_eq!((s.loops.len(), s.loops[0].name.as_str(), s.loops[0].cycle_s), (1, "evening", 60));
    assert_eq!(s.r#loop().map(|l| l.entries.len()), Some(2));
    let now = s.now().expect("the run goes on");
    assert_eq!((now.loop_id, now.entry_index, now.anchor_unix_ms), (7, 0, T0_MS));

    // The kiosk: locked, with the show it had.
    let rec = get("kiosk.cfg");
    assert!(unsafe { lm_kiosk_seed(rec.as_ptr(), rec.len()) }, "starts into the kiosk's show");
    assert!(replay(&get("kiosk_fx.pb")) && replay(&get("kiosk_un.pb")));
    let SMsg::KioskStatus(k) = send(&encode(CMsg::GetKioskStatus(Default::default())), 70_300) else { panic!("kiosk_status") };
    assert!(k.r#enabled && k.r#has_secret && k.r#has_attract);
    assert_eq!((k.r#idle_timeout_s, k.r#attract_name.as_str()), (90, "fx-kept"));
}

struct Rng(u32);
impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 as usize % n
    }
}

/// One damage: flipped bits, random bytes, one value to the end, cut short.
fn damage(b: &mut Vec<u8>, r: &mut Rng, kind: usize) {
    let at = r.below(b.len());
    match kind {
        0 => b[at] ^= 1 << r.below(8),
        1 => (0..8).for_each(|_| {
            let i = r.below(b.len());
            b[i] = r.below(256) as u8;
        }),
        2 => b[at..].fill([0x00, 0xFF, b'Z'][r.below(3)]),
        _ => b.truncate(at),
    }
}

/// Nothing in a damaged file may stop the start (a panic there is a restart loop): one file
/// damaged at a time, then the start, a frame, the first loop pass and what the app reads.
#[test]
fn a_start_goes_on_with_a_damaged_file() {
    load_files();
    start();
    let good = FS.lock().unwrap().clone();
    let names: Vec<_> = good.keys().filter(|n| !n.starts_with("mesh")).cloned().collect();
    let mut r = Rng(0x1195);
    for n in 0..4000 {
        *FS.lock().unwrap() = good.clone();
        let name = &names[n % names.len()];
        damage(FS.lock().unwrap().get_mut(name).unwrap(), &mut r, n / names.len() % 4);
        let now = 1000 + n as i64 * 100;
        boot();
        set_clock(now);
        poll_loop(now + 10);
        unsafe {
            if lm_fx_update(0.0, 0.033, 0, LEDS) {
                for i in 0..lm_map_len().min(LEDS) {
                    let (mut id, mut p, mut rgb) = (0u32, [0f32; 3], [0u8; 3]);
                    if lm_map_led(i, &mut id, p.as_mut_ptr()) {
                        lm_fx_shade(i, p[0], p[1], p[2], rgb.as_mut_ptr());
                    }
                }
            }
        }
        // The app has to be able to read the welcome, or it can't open the lamp. The schedule,
        // the stored effects and the saved looks are answered from the file as it is, so a
        // damaged one can give an answer the app refuses: here they only have to be answered.
        send(&encode(CMsg::Hello(Default::default())), now + 20);
        loops(CMsg::GetLoops(pb::GetLoops { loop_id: 7, ..Default::default() }), now + 20);
        sched_raw(CMsg::GetSchedule(Default::default()));
        send_raw(&encode(CMsg::ListKeypoints(Default::default())), now + 30);
        send_raw(&encode(CMsg::ListStoredEffects(Default::default())), now + 30);
        // The kiosk's record only decoded: a lamp whose record is damaged this way must come
        // up too (its lock is kiosk_test's subject).
        if name.starts_with("kiosk") {
            replay(&get("kiosk_fx.pb"));
            replay(&get("kiosk_un.pb"));
        }
    }
    // And it still takes its good files.
    *FS.lock().unwrap() = good;
    assert_eq!(boot(), (3, true));
    assert!(REPLAYED.iter().all(|f| replay(&get(f))));
}
