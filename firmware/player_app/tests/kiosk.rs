//! Kiosk mode (kiosk_ffi.rs, docs/design/kiosk-mode.md): the lock gate's arm
//! table, the persisted record, the owner config rules, and the whole flow
//! through the C ABI — enable + capture, refusals, RAM-only visitor ops, owner
//! unlock (rate limited, per connection), the idle revert replaying the captured
//! attract frames, pushes, the console "kiosk off", and the boot seed. One flow
//! test: the FFI state is process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::kiosk_ffi::{
    self as k, apply, classify, decode, encode, lm_kiosk_apply_runtime, lm_kiosk_build_push, lm_kiosk_console,
    lm_kiosk_enabled, lm_kiosk_encode_attract, lm_kiosk_gate, lm_kiosk_gen, lm_kiosk_msg_locked,
    lm_kiosk_push_done, lm_kiosk_record, lm_kiosk_reverted, lm_kiosk_seed, lm_kiosk_take_capture, lm_kiosk_tick,
    lm_bare_start_gate, lm_kiosk_drop, lm_kiosk_power_unlock, lm_kiosk_power_unlock_on, lm_kiosk_tick_conns, lm_kiosk_unlocked, remaining_s, revert_after_ms, Class, Request, DEFAULT_CONFIG,
    RECORD_LEN, RECORD_LEN_V1, SRC_BLE, SRC_LINK2, SRC_LINK3, SRC_WSS, TICK_DROP_BLE, TICK_PUSH, TICK_REVERT,
};
use ledmapper_player_ffi::{lm_fx_shade, lm_fx_update, lm_player_handle, lm_player_init, lm_player_replay, FEATURES};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

fn encode_msg(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 8192>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn decode_reply(out: &[u8]) -> Option<SMsg> {
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(out).expect("reply decodes");
    reply.r#msg
}

/// What a transport does: gate first (on `src`), then the handler.
fn send_frame(src: u8, now: u32, frame: &[u8]) -> Option<SMsg> {
    let mut out = vec![0u8; 4096];
    let g = unsafe { lm_kiosk_gate(src, frame.as_ptr(), frame.len(), now, out.as_mut_ptr(), out.len()) };
    assert!(g >= 0);
    if g > 0 {
        return decode_reply(&out[..g as usize]);
    }
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), now as i64, now as i64, out.as_mut_ptr(), out.len()) };
    assert!(n >= 0, "handle returned {n}");
    if n == 0 {
        return None;
    }
    decode_reply(&out[..n as usize])
}

fn send(src: u8, now: u32, msg: CMsg) -> Option<SMsg> {
    send_frame(src, now, &encode_msg(msg))
}

fn status(r: Option<SMsg>) -> pb::KioskStatus {
    match r {
        Some(SMsg::KioskStatus(s)) => s,
        other => panic!("kiosk_status expected, got {other:?}"),
    }
}

fn err_code(r: Option<SMsg>) -> String {
    match r {
        Some(SMsg::Error(e)) => e.r#code.as_str().to_string(),
        other => panic!("expected an error, got {other:?}"),
    }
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

/// A submit_effect frame (hand-encoded: the generated fxb keeps a 64 B cap).
fn submit_frame(id: &str, src: &str) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]);
    len_field(21, &body)
}

fn set_gain(src: u8, now: u32, gain: f32) -> Option<SMsg> {
    let mut u = pb::UniformValue { r#slot: 3, ..Default::default() };
    u.r#value.extend_from_slice(&[gain]).unwrap();
    let mut m = pb::SetUniforms::default();
    m.r#values.push(u).unwrap();
    send(src, now, CMsg::SetUniforms(m))
}

fn brightness(src: u8, now: u32, b: f64) -> Option<SMsg> {
    send(src, now, CMsg::SetBrightness(pb::SetBrightness { r#brightness: b, ..Default::default() }))
}

fn cfg(enabled: Option<bool>, timeout: Option<u32>, capture: bool, secret: Option<&str>) -> CMsg {
    let mut m = pb::SetKioskConfig { r#capture_attract_from_current: capture, ..Default::default() };
    if let Some(e) = enabled {
        m.set_enabled(e);
    }
    if let Some(t) = timeout {
        m.set_idle_timeout_s(t);
    }
    if let Some(s) = secret {
        m.set_owner_secret(micropb::heapless::String::try_from(s).unwrap());
    }
    CMsg::SetKioskConfig(m)
}

fn unlock(src: u8, now: u32, secret: &str) -> Option<SMsg> {
    let mut m = pb::KioskUnlock::default();
    m.r#secret = secret.parse().unwrap();
    send(src, now, CMsg::KioskUnlock(m))
}

fn get(src: u8, now: u32) -> pb::KioskStatus {
    status(send(src, now, CMsg::GetKioskStatus(pb::GetKioskStatus::default())))
}

fn rename(src: u8, now: u32) -> Option<SMsg> {
    let mut m = pb::SetDeviceName::default();
    m.r#name = "Pwned".parse().unwrap();
    send(src, now, CMsg::SetDeviceName(m))
}

/// One frame, then LED 0's colour.
fn led0() -> [u8; 3] {
    assert!(unsafe { lm_fx_update(0.0, 0.016, 0, 1) });
    let mut rgb = [0u8; 3];
    assert!(unsafe { lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()) });
    rgb
}

fn near(a: [u8; 3], b: [u8; 3]) -> bool {
    a.iter().zip(b).all(|(x, y)| (*x as i32 - y as i32).abs() <= 2)
}

const SOLID: &str = r#"uniform vec3 tint : color = 1.0, 0.0, 0.0;
uniform float gain : 0.0 .. 1.0 = 1.0;
void update() {}
vec3 shade(Led led) { return tint * gain; }"#;

const GREEN: &str = r#"void update() {}
vec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }"#;

#[test]
fn arm_table() {
    // Visitor play ops.
    for arm in [17, 21, 22, 23, 28, 31, 39, 44] {
        assert_eq!(classify(arm, &[]), Class::Play, "arm {arm}");
    }
    // Read-only queries (incl. the kiosk's own status + unlock, the OTA status, the
    // wall clock: a visitor's set_wall_clock only fills in an unset clock).
    // get_loops (152) and the visitor's guest pass (154) are reads too.
    for arm in [1, 2, 18, 19, 20, 24, 26, 34, 35, 36, 42, 43, 45, 74, 91, 92, 94, 111, 112, 152, 154] {
        assert_eq!(classify(arm, &[]), Class::Read, "arm {arm}");
    }
    // Refused: mapping, map/topology/led count, rename, colour, hw config, set_jit,
    // pose, keypoint writes, set_fps, sensors/drivers, OTA writes, fx debugger,
    // Wi-Fi policy, kiosk config, get_saved_looks / remove_saved_looks (178, 179),
    // set_clock_config (113: network time and the RTC chip,
    // the owner's), set_loop / delete_loop / loop_control (until the loop engine lands),
    // and anything unknown.
    for arm in [3, 4, 5, 13, 14, 15, 16, 27, 30, 32, 33, 37, 40, 41, 46, 49, 51, 52, 54, 55, 70, 71, 72, 73, 75, 80, 81, 82, 90, 93, 113, 150, 151, 153, 178, 179, 200] {
        assert_eq!(classify(arm, &[]), Class::Refuse, "arm {arm}");
    }
    // mesh_admin (101): the kiosk's lock refuses it. Only while the way out of an old mesh is
    // open does main.cpp kiosk_gate let some of them through (one_arm.rs way_out_ask).
    assert_eq!(classify(101, &[]), Class::Refuse);
    // upload_chunk: an effect window plays, a map window is refused.
    let chunk = |kind: u32| {
        let mut m = pb::UploadChunk { r#upload_id: 1, r#seq: 0, r#last: true, ..Default::default() };
        m.r#kind = pb::UploadChunk_::Kind(kind as i32);
        encode_msg(CMsg::UploadChunk(m))
    };
    assert_eq!(classify(29, &chunk(2)), Class::Play);
    // loop_control: "Back to the show" (resume) is a visitor's; play / stop / skip / pause not.
    let lc = |a: i32| {
        let mut m = pb::LoopControl::default();
        m.r#action = pb::LoopAction(a);
        encode_msg(CMsg::LoopControl(m))
    };
    assert_eq!(classify(153, &lc(5)), Class::Play);
    for a in 1..=4 {
        assert_eq!(classify(153, &lc(a)), Class::Refuse, "loop action {a}");
    }
    assert_eq!(classify(29, &chunk(0)), Class::Refuse);
    assert_eq!(classify(29, &chunk(1)), Class::Refuse);
}

#[test]
fn record_and_rules() {
    assert_eq!(RECORD_LEN, 172, "player_ffi.h LM_KIOSK_RECORD_LEN");
    assert_eq!(RECORD_LEN_V1, 112);
    let mut c = DEFAULT_CONFIG;
    c.enabled = true;
    c.has_attract = true;
    c.timeout_s = 90;
    c.brightness = 0.25;
    c.secret[..3].copy_from_slice(b"boo");
    c.secret_len = 3;
    c.name[..4].copy_from_slice(b"glow");
    c.name_len = 4;
    assert_eq!(decode(&encode(&c)), Some(c));
    assert_eq!(decode(&encode(&c)[..RECORD_LEN - 1]), None);
    let mut bad = encode(&c);
    bad[0] = b'X';
    assert_eq!(decode(&bad), None);
    // A v1 record (kiosk v1 firmware) reads with the v2 defaults.
    let mut v1 = encode(&c)[..RECORD_LEN_V1].to_vec();
    v1[4] = 1;
    let d1 = decode(&v1).unwrap();
    assert_eq!((d1.enabled, d1.timeout_s, d1.secret(), d1.name()), (true, 90, &b"boo"[..], &b"glow"[..]));
    assert_eq!((d1.pass_gen, d1.pass_required, d1.loop_on_idle, d1.visitor_mesh, d1.visitor_ai, d1.n_effects), (0, true, true, true, true, 0));
    assert!(!d1.pass_needed(), "no pass yet: nothing to require");
    assert!(d1.power_unlock, "on for a kiosk set up before the switch existed");
    // ... with v2 firmware too: it left the bit 0. Off is the bit.
    let flags2 = RECORD_LEN_V1 + 16 + 4 + 4;
    assert_eq!(encode(&c)[flags2] & 0xF0, 0);
    let mut off = c;
    off.power_unlock = false;
    assert_eq!(encode(&off)[flags2] & 0xF0, 0x10);
    assert_eq!(decode(&encode(&off)), Some(off));
    // v2 fields round-trip.
    let mut c2 = c;
    c2.pass = [7; 16];
    c2.pass_gen = 3;
    c2.pass_required = false;
    c2.pass_not_after_s = 1_900_000_000;
    c2.loop_on_idle = false;
    c2.visitor_mesh = false;
    c2.visitor_mesh_group = 4;
    c2.visitor_ai = false;
    c2.effects[..2].copy_from_slice(&[k::id_hash(b"a"), k::id_hash(b"b")]);
    c2.n_effects = 2;
    assert_eq!(decode(&encode(&c2)), Some(c2));
    assert!(c2.allows(b"a") && !c2.allows(b"c") && DEFAULT_CONFIG.allows(b"c"));
    let mut wrongv = encode(&c2);
    wrongv[4] = 1;
    assert_eq!(decode(&wrongv), None, "a v2-length record must say v2");
    // Enabled without a secret never decodes enabled.
    let mut nos = c;
    nos.secret_len = 0;
    assert!(!decode(&encode(&nos)).unwrap().enabled);

    let d = DEFAULT_CONFIG;
    let en = Request { enabled: Some(true), ..Default::default() };
    assert_eq!(apply(&d, &en, true), Err("kiosk_secret_required"));
    let en_s = Request { enabled: Some(true), secret: Some(b"boo"), ..Default::default() };
    assert_eq!(apply(&d, &en_s, false), Err("kiosk_no_effect"));
    let (n, cap) = apply(&d, &en_s, true).unwrap();
    assert!(n.enabled && cap, "enabling with no snapshot captures implicitly");
    let long = [b'x'; 33];
    assert_eq!(apply(&d, &Request { secret: Some(&long), ..Default::default() }, true), Err("kiosk_bad_config"));
    assert_eq!(apply(&d, &Request { secret: Some(b""), ..Default::default() }, true), Err("kiosk_bad_config"));
    let (n, cap) = apply(&d, &Request { timeout_s: Some(1), ..Default::default() }, false).unwrap();
    assert_eq!((n.timeout_s, cap), (10, false));

    // Remaining: from the last activity, 0 while the attract show runs, held while unlocked.
    let mut e = DEFAULT_CONFIG;
    e.enabled = true;
    assert_eq!(remaining_s(&e, true, false, 1000, 1000), 120);
    assert_eq!(remaining_s(&e, true, false, 1000, 1500), 120);
    assert_eq!(remaining_s(&e, true, false, 1000, 2001), 119);
    assert_eq!(remaining_s(&e, true, false, 1000, 200_000), 0);
    assert_eq!(remaining_s(&e, false, false, 1000, 2000), 0);
    assert_eq!(remaining_s(&e, true, true, 1000, 200_000), 120);
    // The return waits for the visitor to leave (a 10x backstop), and a mesh member waits a
    // grace for its gateway's relayed return.
    assert_eq!(revert_after_ms(&e, false, false), 120_000);
    assert_eq!(revert_after_ms(&e, true, false), 1_200_000);
    assert_eq!(revert_after_ms(&e, false, true), 150_000);

    // The pass and the D-720 switches through apply.
    let p = [9u8; 16];
    let (n, _) = apply(&d, &Request { pass: Some(&p), ..Default::default() }, false).unwrap();
    assert_eq!((n.pass, n.pass_gen, n.pass_needed()), (p, 1, true));
    let (n2, _) = apply(&n, &Request { pass: Some(&[8u8; 16]), pass_required: Some(false), ..Default::default() }, false).unwrap();
    assert_eq!((n2.pass_gen, n2.pass_needed()), (2, false));
    assert_eq!(apply(&d, &Request { pass: Some(&[1u8; 15]), ..Default::default() }, false), Err("kiosk_bad_config"));
    assert_eq!(apply(&d, &Request { pass: Some(&[0u8; 16]), ..Default::default() }, false), Err("kiosk_bad_config"));
    assert_eq!(apply(&d, &Request { visitor_mesh_group: Some(256), ..Default::default() }, false), Err("kiosk_bad_config"));
    let (g, _) = apply(&d, &Request { visitor_mesh: Some(false), visitor_mesh_group: Some(7), visitor_ai: Some(false), loop_on_idle: Some(false), ..Default::default() }, false).unwrap();
    assert_eq!((g.visitor_mesh, g.visitor_mesh_group, g.visitor_ai, g.loop_on_idle), (false, 7, false, false));
    assert!(g.power_unlock, "kept when a config doesn't say");
    let (g, _) = apply(&g, &Request { power_unlock: Some(false), ..Default::default() }, false).unwrap();
    assert!(!g.power_unlock);
}

/// get_saved_looks, and remove_saved_looks of one key and of sixteen: alone, and as the inner
/// message of a mesh_send (hand-encoded: the firmware's Rust types leave them out).
fn saved_looks_frames() -> Vec<Vec<u8>> {
    let keys = |n: u32| len_field(179, &len_field(1, &(1..=n).flat_map(u32::to_le_bytes).collect::<Vec<u8>>()));
    let mut frames = vec![len_field(178, &[]), keys(1), keys(16)];
    for i in 0..3 {
        let mut m = pb::MeshSend::default();
        m.r#inner.extend_from_slice(&frames[i]).unwrap();
        frames.push(encode_msg(CMsg::MeshSend(m)));
    }
    frames
}

#[test]
fn kiosk_flow() {
    lm_player_init(1);
    assert!(FEATURES.contains(&"kiosk"), "kiosk advertised");
    let w = SRC_WSS;
    let b = SRC_BLE;
    let mut now = 1_000u32;
    unsafe { lm_kiosk_tick(now, true, true) };

    // Disabled: everything passes, nothing is locked.
    let s = get(w, now);
    assert!(!s.r#enabled && !s.r#has_attract && !s.r#has_secret);
    assert_eq!(s.r#idle_timeout_s, 120);

    // The owner sets the attract show up: red at half gain, brightness 0.4.
    let f = submit_frame("attract", SOLID);
    assert!(matches!(send_frame(w, now, &f), Some(SMsg::ResultReady(_))));
    assert!(matches!(set_gain(w, now, 0.5), Some(SMsg::PlaybackState(_))));
    assert!(matches!(brightness(w, now, 0.4), Some(SMsg::Welcome(_))));
    assert!(!unsafe { lm_kiosk_msg_locked() });
    let attract_rgb = led0();
    assert!(near(attract_rgb, [128, 0, 0]), "{attract_rgb:?}");

    // Enabling needs a secret.
    assert_eq!(err_code(send(w, now, cfg(Some(true), None, false, None))), "kiosk_secret_required");
    let g0 = unsafe { lm_kiosk_gen() };
    let s = status(send(w, now, cfg(Some(true), Some(10), false, Some("boo"))));
    assert!(s.r#enabled && s.r#has_attract && s.r#has_secret && s.r#attract_active);
    assert_eq!(s.r#attract_name.as_str(), "attract");
    assert!((s.r#attract_brightness - 0.4).abs() < 1e-3);
    assert_eq!((s.r#idle_timeout_s, s.r#idle_remaining_s, s.r#owner_unlocked), (10, 0, false));
    assert_ne!(unsafe { lm_kiosk_gen() }, g0, "the record is persisted");
    assert!(unsafe { lm_kiosk_enabled() });
    assert!(unsafe { lm_kiosk_take_capture() }, "implicit capture");
    assert!(!unsafe { lm_kiosk_take_capture() });
    // The config push (to every connection).
    assert_eq!(unsafe { lm_kiosk_tick(now, true, true) } & TICK_PUSH, TICK_PUSH);
    let mut out = vec![0u8; 512];
    let n = unsafe { lm_kiosk_build_push(b, now, out.as_mut_ptr(), out.len()) };
    assert_eq!(status(decode_reply(&out[..n as usize])).r#event.0, k::EVENT_CONFIG as i32);
    unsafe { lm_kiosk_push_done() };

    // The captured frames (what main.cpp writes to /lfs/kiosk_fx.pb + kiosk_un.pb).
    let mut fx = vec![0u8; 8192];
    let fxn = unsafe { lm_kiosk_encode_attract(0, fx.as_mut_ptr(), fx.len()) };
    assert!(fxn > 0);
    fx.truncate(fxn as usize);
    assert_eq!(fx, f, "the attract effect re-encodes exactly as uploaded");
    let mut un = vec![0u8; 1024];
    let unn = unsafe { lm_kiosk_encode_attract(1, un.as_mut_ptr(), un.len()) };
    assert!(unn > 0);
    un.truncate(unn as usize);
    let mut rec = [0u8; RECORD_LEN];
    unsafe { lm_kiosk_record(rec.as_mut_ptr()) };
    assert!(decode(&rec).unwrap().enabled);

    // Locked (both connections). Refused ops never reach a handler.
    now += 1_000;
    assert_eq!(err_code(rename(b, now)), "kiosk_locked");
    assert!(unsafe { lm_kiosk_msg_locked() });
    assert_eq!(err_code(send(w, now, cfg(Some(false), None, false, None))), "kiosk_locked");
    assert_eq!(err_code(send(b, now, CMsg::SetHardwareConfig(pb::SetHardwareConfig::default()))), "kiosk_locked");
    assert_eq!(err_code(send(b, now, CMsg::SaveKeypoint(pb::SaveKeypoint::default()))), "kiosk_locked");
    assert_eq!(err_code(send(b, now, CMsg::OtaBegin(pb::OtaBegin::default()))), "kiosk_locked");
    assert_eq!(err_code(send(b, now, CMsg::SetWifiPolicy(pb::SetWifiPolicy::default()))), "kiosk_locked");
    for f in saved_looks_frames() {
        for src in [w, b, k::SRC_MESH_VISITOR] {
            assert_eq!(err_code(send_frame(src, now, &f)), "kiosk_locked", "removing looks needs an unlocked lamp");
        }
    }
    assert!(get(b, now).r#attract_active, "reads are not activity");

    // A visitor plays: allowed, locked (not persisted), and starts the timer.
    assert!(matches!(send_frame(b, now, &submit_frame("visitor", GREEN)), Some(SMsg::ResultReady(_))));
    assert!(unsafe { lm_kiosk_msg_locked() }, "visitor effect: RAM only");
    assert!(near(led0(), [0, 255, 0]));
    assert!(matches!(brightness(b, now, 1.0), Some(SMsg::Welcome(_))), "no brightness cap");
    let s = get(b, now);
    assert!(!s.r#attract_active);
    assert_eq!(s.r#idle_remaining_s, 10);
    assert_eq!(unsafe { lm_kiosk_tick(now, true, true) }, TICK_PUSH, "activity after the attract show");
    let n = unsafe { lm_kiosk_build_push(b, now, out.as_mut_ptr(), out.len()) };
    assert_eq!(status(decode_reply(&out[..n as usize])).r#event.0, k::EVENT_ACTIVITY as i32);
    unsafe { lm_kiosk_push_done() };
    now += 4_000;
    assert!(matches!(set_gain(b, now, 0.9), Some(SMsg::PlaybackState(_))), "activity again");
    assert_eq!(unsafe { lm_kiosk_tick(now, true, true) }, 0, "no push per op");
    assert_eq!(get(w, now + 3_000).r#idle_remaining_s, 7);

    // Owner unlock: a wrong secret, then the lockout, then the right one.
    assert_eq!(err_code(unlock(w, now, "nope")), "kiosk_bad_secret");
    assert_eq!(err_code(unlock(w, now + 500, "boo")), "kiosk_bad_secret");
    let s = status(unlock(w, now + 2_500, "boo"));
    assert!(s.r#owner_unlocked);
    now += 2_500;
    // Per connection: wss is unlocked, BLE is not.
    assert!(!get(b, now).r#owner_unlocked);
    assert_eq!(err_code(rename(b, now)), "kiosk_locked");
    assert!(matches!(rename(w, now), Some(SMsg::Welcome(_))));
    assert!(!unsafe { lm_kiosk_msg_locked() }, "the owner's ops persist");
    for f in saved_looks_frames() {
        let mut g = |src| unsafe { lm_kiosk_gate(src, f.as_ptr(), f.len(), now, out.as_mut_ptr(), out.len()) };
        assert_eq!(g(w), 0, "unlocked: main.cpp handles it");
        assert!(g(b) > 0, "the other connection stays locked");
    }
    // The P4's further front-end link sessions: each its own connection and unlock (the P4
    // reports them to the C6, which answers the mesh arms on unlocked sessions only).
    let (l2, l3) = (SRC_LINK2, SRC_LINK3);
    let all = 1 << w | 1 << b | 1 << l2 | 1 << l3;
    unsafe { lm_kiosk_tick_conns(now, all) };
    assert!(unsafe { lm_kiosk_unlocked(w) && !lm_kiosk_unlocked(b) && !lm_kiosk_unlocked(l2) });
    assert!(!get(l2, now).r#owner_unlocked);
    assert_eq!(err_code(rename(l2, now)), "kiosk_locked");
    assert!(status(unlock(l2, now, "boo")).r#owner_unlocked);
    assert!(unsafe { lm_kiosk_unlocked(l2) && !lm_kiosk_unlocked(l3) });
    assert!(matches!(rename(l2, now), Some(SMsg::Welcome(_))));
    assert_eq!(err_code(rename(l3, now)), "kiosk_locked");
    // Its session ends (the front end's LK_OP_RESET): locked again; the others keep theirs.
    unsafe { lm_kiosk_tick_conns(now, all & !(1 << l2)) };
    assert!(unsafe { !lm_kiosk_unlocked(l2) && lm_kiosk_unlocked(w) });
    unsafe { lm_kiosk_tick_conns(now, all) };
    assert!(!unsafe { lm_kiosk_unlocked(l2) }, "a session that reopens starts locked");
    assert_eq!(err_code(rename(l2, now)), "kiosk_locked");
    // A reset session's unlock ends at once, before any tick (its id may be reused next).
    assert!(status(unlock(l3, now, "boo")).r#owner_unlocked);
    unsafe { lm_kiosk_drop(l3) };
    assert!(unsafe { !lm_kiosk_unlocked(l3) });
    assert_eq!(err_code(rename(l3, now)), "kiosk_locked");
    unsafe { lm_kiosk_drop(0) };
    unsafe { lm_kiosk_drop(200) };
    // A firmware package, the updater's own included (ota_app.cpp writes that one itself): the
    // unlocked connection's. No other one starts it, goes on with it, ends it or restarts into
    // it, whatever the owner's has written so far.
    let mut begin = len_field(1, &[0x5a; 108]); // the manifest
    begin.extend([2 << 3, 1]); // allow_downgrade
    let writes = [len_field(70, &begin), len_field(71, &len_field(2, &[7; 64])), len_field(72, &[]), len_field(73, &[]), len_field(75, &[])];
    let asks = |src: u8, f: &[u8]| {
        let mut out = vec![0u8; 256];
        let n = unsafe { lm_kiosk_gate(src, f.as_ptr(), f.len(), now, out.as_mut_ptr(), out.len()) };
        (n != 0).then(|| err_code(decode_reply(&out[..n.max(0) as usize])))
    };
    for f in &writes {
        assert_eq!(asks(w, f), None, "the owner's");
        for src in [b, l2, l3, k::SRC_MESH_VISITOR] {
            assert_eq!(asks(src, f).as_deref(), Some("kiosk_locked"), "source {src}");
        }
    }
    // The owner's connection ends half way: the next one there starts locked and can't go on.
    unsafe { lm_kiosk_drop(w) };
    for f in &writes {
        assert_eq!(asks(w, f).as_deref(), Some("kiosk_locked"));
    }
    unsafe { lm_kiosk_tick_conns(now, all) }; // the loop sees the new connection
    assert!(status(unlock(w, now, "boo")).r#owner_unlocked);
    // The plain tick (the C6 players) leaves the link sessions alone.
    unsafe { lm_kiosk_tick(now, true, true) };
    assert!(unsafe { lm_kiosk_unlocked(w) });
    // The timer is held while the owner is unlocked. The BLE visitor, idle for a minute,
    // gives way to the next phone (D-719), once.
    assert_eq!(unsafe { lm_kiosk_tick(now + 60_000, true, true) }, TICK_DROP_BLE);
    assert_eq!(unsafe { lm_kiosk_tick(now + 60_000, true, true) }, 0);
    now += 60_000;
    assert_eq!(get(b, now).r#idle_remaining_s, 10);
    // The owner's connection drops: locked again.
    unsafe { lm_kiosk_tick(now, false, true) };
    unsafe { lm_kiosk_tick(now, true, true) };
    assert!(!get(w, now).r#owner_unlocked);
    assert_eq!(err_code(rename(w, now)), "kiosk_locked");

    // The idle revert waits for the visitor to leave (up to 10 timeouts)...
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_000, true, true) }, 0);
    unsafe { lm_kiosk_tick(now, true, false) };
    // ... then it is due after the timeout, and replaying the captured frames
    // brings the attract show back (effect, uniforms, brightness, deck A).
    assert_eq!(unsafe { lm_kiosk_tick(now + 9_000, true, true) }, 0);
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_000, true, true) } & TICK_REVERT, TICK_REVERT);
    now += 10_000;
    let mut o = vec![0u8; 4096];
    for frame in [&fx, &un] {
        assert!(unsafe { lm_player_replay(frame.as_ptr(), frame.len(), 0, o.as_mut_ptr(), o.len()) } > 0);
    }
    unsafe { lm_kiosk_apply_runtime() };
    unsafe { lm_kiosk_reverted(now) };
    assert!(near(led0(), attract_rgb), "attract restored");
    assert_eq!(unsafe { lm_kiosk_tick(now, true, true) }, TICK_PUSH);
    let n = unsafe { lm_kiosk_build_push(w, now, out.as_mut_ptr(), out.len()) };
    let s = status(decode_reply(&out[..n as usize]));
    assert_eq!(s.r#event.0, k::EVENT_REVERTED as i32);
    assert!(s.r#attract_active && s.r#idle_remaining_s == 0);
    unsafe { lm_kiosk_push_done() };
    // Brightness came back to the snapshot's (welcome echoes it).
    match send(w, now, CMsg::Hello(pb::Hello::default())) {
        Some(SMsg::Welcome(wl)) => assert!((wl.brightness().copied().unwrap() - 0.4).abs() < 1e-3),
        other => panic!("welcome expected, got {other:?}"),
    }
    // No second revert without new activity.
    assert_eq!(unsafe { lm_kiosk_tick(now + 60_000, true, true) } & TICK_REVERT, 0);

    // The console recovery path.
    let mut reply = [0u8; 160];
    let line = b" off";
    let g1 = unsafe { lm_kiosk_gen() };
    let rn = unsafe { lm_kiosk_console(line.as_ptr(), line.len(), reply.as_mut_ptr(), reply.len()) };
    assert!(rn > 0);
    assert!(String::from_utf8_lossy(&reply[..rn as usize]).contains("disabled"));
    assert_ne!(unsafe { lm_kiosk_gen() }, g1);
    assert!(!unsafe { lm_kiosk_enabled() });
    assert!(matches!(rename(b, now), Some(SMsg::Welcome(_))), "unlocked for everyone");
    let bad = b" bogus";
    assert_eq!(unsafe { lm_kiosk_console(bad.as_ptr(), bad.len(), reply.as_mut_ptr(), reply.len()) }, -1);

    // Boot: the enabled record seeds the kiosk and asks for the attract boot.
    assert!(unsafe { lm_kiosk_seed(rec.as_ptr(), rec.len()) });
    assert!(unsafe { lm_kiosk_enabled() });
    assert!(!unsafe { lm_kiosk_seed(core::ptr::null(), 0) } || unsafe { lm_kiosk_enabled() });
    let _ = k::EVENT_NONE;

    // The power rhythm: kiosk mode off without the secret, and nothing else changes.
    assert!(unsafe { lm_kiosk_seed(rec.as_ptr(), rec.len()) });
    assert!(get(b, now).power_unlock().copied() == Some(true), "on by default, and always reported");
    assert!(unsafe { lm_kiosk_power_unlock_on() });
    let g2 = unsafe { lm_kiosk_gen() };
    assert!(unsafe { lm_kiosk_power_unlock() });
    assert!(!unsafe { lm_kiosk_enabled() } && !unsafe { lm_kiosk_power_unlock_on() });
    assert_ne!(unsafe { lm_kiosk_gen() }, g2, "persisted");
    let mut after = [0u8; RECORD_LEN];
    unsafe { lm_kiosk_record(after.as_mut_ptr()) };
    let mut want = decode(&rec).unwrap();
    want.enabled = false;
    assert_eq!(decode(&after), Some(want), "the secret, the pass, the show and the settings stay");
    assert!(matches!(rename(b, now), Some(SMsg::Welcome(_))));
    // No kiosk: nothing to do.
    let g3 = unsafe { lm_kiosk_gen() };
    assert!(!unsafe { lm_kiosk_power_unlock() });
    assert_eq!(unsafe { lm_kiosk_gen() }, g3);

    // The owner's switch is off: the lock stays. A visitor can't change the switch.
    let mut m = pb::SetKioskConfig::default();
    m.set_enabled(true);
    m.set_power_unlock(false);
    assert_eq!(status(send(w, now, CMsg::SetKioskConfig(m))).power_unlock().copied(), Some(false));
    assert!(unsafe { lm_kiosk_enabled() } && !unsafe { lm_kiosk_power_unlock_on() });
    assert!(!unsafe { lm_kiosk_power_unlock() });
    assert!(unsafe { lm_kiosk_enabled() }, "the lock stays");
    let mut m = pb::SetKioskConfig::default();
    m.set_power_unlock(true);
    assert_eq!(err_code(send(b, now, CMsg::SetKioskConfig(m))), "kiosk_locked");
    // The USB console still turns it off.
    assert!(unsafe { lm_kiosk_console(line.as_ptr(), line.len(), reply.as_mut_ptr(), reply.len()) } > 0);
    assert!(!unsafe { lm_kiosk_enabled() });
}

/// The P4's bare start (#2435): status (hello, time_sync_ping, get_ota_status) and the update arms pass, from
/// anyone; everything else, ota_reboot and every setting included, is refused "bare_start".
#[test]
fn bare_start_gate() {
    let frame = |arm: u32| {
        let mut f = Vec::new();
        let mut tag = arm << 3 | 2;
        while tag >= 0x80 {
            f.push((tag as u8) | 0x80);
            tag >>= 7;
        }
        f.push(tag as u8);
        f.push(0);
        f
    };
    let gate = |arm: u32| {
        let f = frame(arm);
        let mut out = vec![0u8; 512];
        let g = unsafe { lm_bare_start_gate(f.as_ptr(), f.len(), out.as_mut_ptr(), out.len()) };
        assert!(g >= 0);
        (g, out)
    };
    for arm in [1, 2, 70, 71, 72, 73, 74] {
        assert_eq!(gate(arm).0, 0, "arm {arm} passes");
    }
    for arm in (3..400).filter(|a| ![70, 71, 72, 73, 74].contains(a)) {
        let (g, out) = gate(arm);
        assert!(g > 0, "arm {arm} refused");
        assert_eq!(err_code(decode_reply(&out[..g as usize])), "bare_start", "arm {arm}");
    }
    // Not an envelope at all: refused too.
    let mut out = vec![0u8; 512];
    assert!(unsafe { lm_bare_start_gate([0xffu8; 3].as_ptr(), 3, out.as_mut_ptr(), out.len()) } > 0);
    // Several arms in one message: refused.
    for (first, second) in [(1, 8), (8, 1), (70, 74), (1, 1)] {
        let f = [frame(first), frame(second)].concat();
        let g = unsafe { lm_bare_start_gate(f.as_ptr(), f.len(), out.as_mut_ptr(), out.len()) };
        assert!(g > 0, "{first} then {second}");
        assert_eq!(err_code(decode_reply(&out[..g as usize])), "bare_start");
    }
    // No room for the reply: refused (kiosk_gate.h).
    let f = frame(8);
    assert!(unsafe { lm_bare_start_gate(f.as_ptr(), f.len(), out.as_mut_ptr(), 4) } < 0);
}
