//! Kiosk v2 (kiosk_ffi.rs, docs/design/kiosk-mode.md "Visitors", D-715..D-720) through the
//! C ABI: the guest pass (made on the device, shown to the owner only, required for play,
//! rate limited, expiring, rotated), the kiosk effects, the visitor's scratch effect and its
//! wipe after the crossfade back to the attract show, "Back to the show", the D-719 takeover,
//! and the D-720 mesh visitor scope (the gateway's mesh_send gate, a member's relayed play).
//! One flow test: the FFI state is process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::kiosk_ffi::{
    self as k, lm_kiosk_build_push, lm_kiosk_gate, lm_kiosk_internal, lm_kiosk_msg_locked, lm_kiosk_push_done,
    lm_kiosk_revert_attract, lm_kiosk_revert_due, lm_kiosk_revert_target, lm_kiosk_reverted, lm_kiosk_scratch_mask,
    lm_kiosk_set_rng, lm_kiosk_take_capture, lm_kiosk_tick, lm_kiosk_visitor_group, lm_kiosk_wipe_poll, lm_kiosk_adv_flags,
    lm_kiosk_encode_attract, MESH_GRACE_MS, REVERT_ATTRACT, SRC_BLE, SRC_MESH_VISITOR, SRC_WSS, TICK_DROP_BLE, TICK_PUSH,
    TICK_REVERT, TICK_WIPE,
};
use ledmapper_player_ffi::{lm_brightness_due, lm_brightness_stored, lm_player_handle, lm_player_init, lm_sched_apply, FEATURES};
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

/// A submit_effect frame onto `deck` (hand-encoded: the generated fxb keeps a 64 B cap).
fn submit_frame(id: &str, src: &str, deck: u8) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1, 4 << 3, deck]);
    len_field(21, &body)
}

fn get(src: u8, now: u32) -> pb::KioskStatus {
    status(send(src, now, CMsg::GetKioskStatus(pb::GetKioskStatus::default())))
}

fn hello(src: u8, now: u32, pass: &[u8], gen: u32) -> Option<SMsg> {
    let mut m = pb::KioskVisitorHello { r#gen: gen, ..Default::default() };
    m.r#pass.extend_from_slice(pass).unwrap();
    send(src, now, CMsg::KioskVisitorHello(m))
}

fn brightness(src: u8, now: u32, b: f64) -> Option<SMsg> {
    send(src, now, CMsg::SetBrightness(pb::SetBrightness { r#brightness: b, ..Default::default() }))
}

fn crossfade_to(src: u8, now: u32, pos: f64) -> Option<SMsg> {
    send(src, now, CMsg::SetCrossfade(pb::SetCrossfade { r#position: pos, ..Default::default() }))
}

fn resume(apply_at: Option<u32>) -> Vec<u8> {
    let mut m = pb::LoopControl::default();
    m.r#action = pb::LoopAction(5);
    if let Some(a) = apply_at {
        m.set_apply_at_ms(a);
    }
    encode_msg(CMsg::LoopControl(m))
}

fn mesh_send(inner: &[u8]) -> Vec<u8> {
    let mut m = pb::MeshSend::default();
    m.r#inner.extend_from_slice(inner).unwrap();
    encode_msg(CMsg::MeshSend(m))
}

/// The crossfade position (welcome.crossfade).
fn crossfade() -> f64 {
    match send(SRC_WSS, 0, CMsg::Hello(pb::Hello::default())) {
        Some(SMsg::Welcome(w)) => w.crossfade().copied().unwrap_or(0.0),
        other => panic!("welcome expected, got {other:?}"),
    }
}

/// A frame at `ms` (the schedule's ramps advance here).
fn frame(ms: i64) {
    unsafe { lm_sched_apply(ms) };
}

const SOLID: &str = r#"uniform float gain : 0.0 .. 1.0 = 1.0;
void update() {}
vec3 shade(Led led) { return vec3(1.0, 0.0, 0.0) * gain; }"#;

const GREEN: &str = r#"void update() {}
vec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }"#;

/// A fixed "random" pass source (the firmware's is esp_fill_random).
unsafe extern "C" fn test_rng(out: *mut u8, n: usize) {
    static mut CALL: u8 = 0;
    CALL = CALL.wrapping_add(1);
    for i in 0..n {
        *out.add(i) = CALL.wrapping_mul(31).wrapping_add(i as u8) | 1;
    }
}

#[test]
fn visitor_flow() {
    lm_player_init(1);
    assert!(FEATURES.contains(&"kiosk_pass"), "kiosk v2 advertised");
    let (w, b) = (SRC_WSS, SRC_BLE);
    let mut now = 1_000u32;
    unsafe { lm_kiosk_tick(now, true, true) };

    // The owner: an attract show, the kiosk on, unlocked to set the visitor side up.
    let attract = submit_frame("attract", SOLID, 0);
    assert!(matches!(send_frame(w, now, &attract), Some(SMsg::ResultReady(_))));
    assert!(!matches!(brightness(w, now, 0.4), Some(SMsg::Error(_))));
    let mut cfg = pb::SetKioskConfig::default();
    cfg.set_enabled(true);
    cfg.set_idle_timeout_s(10);
    cfg.set_owner_secret("boo".parse().unwrap());
    assert!(status(send(w, now, CMsg::SetKioskConfig(cfg))).r#enabled);
    assert!(unsafe { lm_kiosk_take_capture() });
    let mut fx = vec![0u8; 8192];
    let n = unsafe { lm_kiosk_encode_attract(0, fx.as_mut_ptr(), fx.len()) };
    fx.truncate(n as usize);
    let mut un = vec![0u8; 1024];
    let n = unsafe { lm_kiosk_encode_attract(1, un.as_mut_ptr(), un.len()) };
    un.truncate(n as usize);
    let mut u = pb::KioskUnlock::default();
    u.r#secret = "boo".parse().unwrap();
    assert!(status(send(w, now, CMsg::KioskUnlock(u))).r#owner_unlocked);

    // No entropy source: no pass can be made.
    let mut rot = pb::SetKioskConfig { r#rotate_guest_pass: true, ..Default::default() };
    assert_eq!(err_code(send(w, now, CMsg::SetKioskConfig(rot.clone()))), "kiosk_bad_config");
    unsafe { lm_kiosk_set_rng(Some(test_rng)) };
    // A pass made on the device: the owner's reply carries it (the QR), pushes never do.
    let mut set = pb::KioskEffectSet::default();
    set.r#effect_ids.push("calm".parse().unwrap()).unwrap();
    set.r#effect_ids.push("party".parse().unwrap()).unwrap();
    rot.set_kiosk_effects(set);
    let s = status(send(w, now, CMsg::SetKioskConfig(rot.clone())));
    assert_eq!(s.r#guest_pass_gen, 1);
    assert!(s.r#guest_pass_required && s.r#loop_on_idle && s.r#visitor_mesh && s.r#visitor_ai);
    let pass1 = s.r#guest_pass.to_vec();
    assert_eq!(pass1.len(), 16);
    let mut out = vec![0u8; 1024];
    assert_ne!(unsafe { lm_kiosk_tick(now, true, true) } & TICK_PUSH, 0);
    let n = unsafe { lm_kiosk_build_push(w, now, out.as_mut_ptr(), out.len()) };
    let pushed = status(decode_reply(&out[..n as usize]));
    assert!(pushed.r#guest_pass.is_empty(), "never pushed");
    assert_eq!(pushed.r#guest_pass_gen, 1);
    unsafe { lm_kiosk_push_done() };
    // The visitor sees the generation, never the pass.
    let vs = get(b, now);
    assert!(vs.r#guest_pass.is_empty() && !vs.r#visitor_ok && vs.r#guest_pass_required);
    // The advertisement: kiosk on, pass required, visitors control the group.
    assert_eq!(unsafe { lm_kiosk_adv_flags() }, 0b1011);

    // Without the pass a visitor reads but does not play.
    now += 1_000;
    assert_eq!(err_code(brightness(b, now, 1.0)), "kiosk_pass_required");
    assert_eq!(err_code(send_frame(b, now, &submit_frame("mine", GREEN, 1))), "kiosk_pass_required");
    // A wrong pass (or generation) is refused and rate limited.
    assert_eq!(err_code(hello(b, now, &[1u8; 16], 1)), "kiosk_bad_pass");
    assert_eq!(err_code(hello(b, now + 500, &pass1, 1)), "kiosk_bad_pass");
    assert_eq!(err_code(hello(b, now + 2_500, &pass1, 9)), "kiosk_bad_pass");
    now += 5_000;
    let s = status(hello(b, now, &pass1, 1));
    assert!(s.r#visitor_ok && s.r#guest_pass.is_empty());
    assert!(!get(w, now).r#visitor_ok, "per connection");

    // A kiosk effect is allowed, another stored effect is not (before the handler).
    let lse = |id: &str| {
        let mut m = pb::LoadStoredEffect { r#deck: 1, r#activate: true, ..Default::default() };
        m.r#effect_id = id.parse().unwrap();
        CMsg::LoadStoredEffect(m)
    };
    assert_eq!(err_code(send(b, now, lse("secret-owner-fx"))), "kiosk_not_allowed");
    assert_ne!(err_code(send(b, now, lse("calm"))), "kiosk_not_allowed", "a kiosk effect reaches the store");
    // The visitor's own effect onto the hidden deck, faded in: a scratch deck, RAM only.
    assert!(matches!(send_frame(b, now, &submit_frame("mine", GREEN, 1)), Some(SMsg::ResultReady(_))));
    assert!(unsafe { lm_kiosk_msg_locked() });
    assert_eq!(unsafe { lm_kiosk_scratch_mask() }, 0b10);
    assert!(!matches!(crossfade_to(b, now, 1.0), Some(SMsg::Error(_))));
    unsafe { lm_brightness_stored(lm_brightness_due(now as i64)) }; // the owner's 40 %
    assert!(!matches!(brightness(b, now, 1.0), Some(SMsg::Error(_))));
    assert_eq!(unsafe { lm_brightness_due(now as i64 + 60_000) }, 0, "a visitor's level is not kept");
    let s = get(b, now);
    assert!(s.r#scratch_active && !s.r#attract_active);
    // A visitor is connected: the advertisement says busy.
    assert_eq!(unsafe { lm_kiosk_adv_flags() } & 0b100, 0b100);
    // The owner's load over it is not scratch.
    assert!(matches!(send_frame(w, now, &submit_frame("owner-b", GREEN, 1)), Some(SMsg::ResultReady(_))));
    assert_eq!(unsafe { lm_kiosk_scratch_mask() }, 0);
    assert!(matches!(send_frame(b, now, &submit_frame("mine", GREEN, 1)), Some(SMsg::ResultReady(_))));
    assert_eq!(unsafe { lm_kiosk_scratch_mask() }, 0b10);
    // The owner's connection drops: the timer runs, but a visitor connected holds it.
    unsafe { lm_kiosk_tick(now, false, true) };
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_000, false, true) } & TICK_REVERT, 0);
    // D-719: idle for a minute, the BLE visitor gives way.
    assert_eq!(unsafe { lm_kiosk_tick(now + 60_000, false, true) } & TICK_DROP_BLE, TICK_DROP_BLE);
    // They leave: nothing happens before the timeout...
    unsafe { lm_kiosk_tick(now + 1_000, false, false) };
    assert_eq!(unsafe { lm_kiosk_tick(now + 9_000, false, false) } & TICK_REVERT, 0);
    // ... then the return to the show: a crossfade onto the attract show (deck A, hidden).
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_000, false, false) } & TICK_REVERT, TICK_REVERT);
    now += 10_000;
    let mut relay = true;
    let at = unsafe { lm_kiosk_revert_due(now as i64, &mut relay) };
    assert_eq!((at, relay), (now as i64, false), "on its own timer, nothing relayed to relay");
    assert_eq!(unsafe { lm_kiosk_revert_target() }, REVERT_ATTRACT);
    assert!(unsafe { lm_kiosk_revert_attract(fx.as_ptr(), fx.len(), un.as_ptr(), un.len(), at) });
    unsafe { lm_kiosk_reverted(now) };
    // Mid-fade: the scratch deck still shows, nothing is wiped; the fade never cuts.
    frame(now as i64 + 1_000);
    let mid = crossfade();
    assert!(mid > 0.2 && mid < 0.8, "fading: {mid}");
    let bits = unsafe { lm_kiosk_tick(now + 1_000, false, false) };
    assert_eq!(bits & TICK_WIPE, TICK_WIPE);
    assert_eq!(unsafe { lm_kiosk_wipe_poll(now + 1_000) }, 0);
    // Faded: the scratch deck B is unloaded; the attract show runs on deck A at its brightness.
    frame(now as i64 + 2_100);
    assert_eq!(unsafe { lm_kiosk_wipe_poll(now + 2_100) }, 0b10);
    assert_eq!(unsafe { lm_kiosk_scratch_mask() }, 0);
    assert_eq!(unsafe { lm_kiosk_tick(now + 2_100, false, false) } & TICK_WIPE, 0);
    assert!(crossfade() < 0.01);
    match send(w, now, CMsg::Hello(pb::Hello::default())) {
        Some(SMsg::Welcome(wl)) => assert!((wl.brightness().copied().unwrap() - 0.4).abs() < 0.01, "the show's brightness"),
        other => panic!("welcome expected, got {other:?}"),
    }
    assert!(get(w, now).r#attract_active);
    // The show is on deck B now: a re-capture takes it from there (the attract effect).
    let mut again = vec![0u8; 8192];
    let n = unsafe { lm_kiosk_encode_attract(0, again.as_mut_ptr(), again.len()) };
    assert_eq!(&again[..n as usize], &fx[..], "the same attract frame, from deck B");

    // "Back to the show": the visitor asks; the return starts on that frame (a mesh's).
    now += 1_000;
    unsafe { lm_kiosk_tick(now, false, true) };
    assert!(status(hello(b, now, &pass1, 1)).r#visitor_ok);
    assert!(matches!(send_frame(b, now, &submit_frame("mine2", GREEN, 1)), Some(SMsg::ResultReady(_))));
    let _ = send_frame(b, now, &resume(None));
    assert_eq!(unsafe { lm_kiosk_tick(now, false, true) } & TICK_REVERT, TICK_REVERT, "at once, connected or not");
    let at = unsafe { lm_kiosk_revert_due(now as i64, &mut relay) };
    assert_eq!(at, now as i64);
    unsafe { lm_kiosk_reverted(now) };
    unsafe { lm_kiosk_push_done() };

    // Rotation retires the old QR: a new connection with it is refused.
    unsafe { lm_kiosk_tick(now + 3_000, true, true) };
    let mut u = pb::KioskUnlock::default();
    u.r#secret = "boo".parse().unwrap();
    assert!(status(send(w, now + 3_000, CMsg::KioskUnlock(u))).r#owner_unlocked);
    let s = status(send(w, now + 3_000, CMsg::SetKioskConfig(pb::SetKioskConfig { r#rotate_guest_pass: true, ..Default::default() })));
    assert_eq!(s.r#guest_pass_gen, 2);
    let pass2 = s.r#guest_pass.to_vec();
    assert_ne!(pass1, pass2);
    assert!(!get(b, now + 3_000).r#visitor_ok, "a rotation ends the old pass's visitors");
    assert_eq!(err_code(hello(b, now + 3_000, &pass1, 1)), "kiosk_bad_pass");
    assert!(status(hello(b, now + 6_000, &pass2, 2)).r#visitor_ok);
    // The owner sets one pass for every member of a mesh kiosk (one QR for the site).
    let mut same = pb::SetKioskConfig::default();
    same.set_guest_pass(micropb::heapless::Vec::from_slice(&[5u8; 16]).unwrap());
    let s = status(send(w, now + 6_000, CMsg::SetKioskConfig(same)));
    assert_eq!((s.r#guest_pass.as_slice(), s.r#guest_pass_gen), (&[5u8; 16][..], 3));
    // The owner leaves: the unlock ends with the connection.
    unsafe { lm_kiosk_tick(now + 6_000, false, true) };

    // D-720 on the gateway: a visitor's mesh_send in the visitor scope passes the gate,
    // and the relay goes to the kiosk's group; outside the scope it is refused.
    now += 10_000;
    unsafe { lm_kiosk_tick(now, false, false) };
    unsafe { lm_kiosk_tick(now, false, true) };
    let bright = encode_msg(CMsg::SetBrightness(pb::SetBrightness { r#brightness: 0.7, ..Default::default() }));
    let ms = mesh_send(&bright);
    let mut o = vec![0u8; 512];
    let g = unsafe { lm_kiosk_gate(b, ms.as_ptr(), ms.len(), now, o.as_mut_ptr(), o.len()) };
    assert_eq!(err_code(decode_reply(&o[..g as usize])), "kiosk_pass_required");
    assert!(status(hello(b, now, &[5u8; 16], 3)).r#visitor_ok);
    let g = unsafe { lm_kiosk_gate(b, ms.as_ptr(), ms.len(), now, o.as_mut_ptr(), o.len()) };
    assert_eq!(g, 0);
    assert_eq!(unsafe { lm_kiosk_visitor_group() }, 0, "every member");
    let rename = encode_msg(CMsg::SetDeviceName(pb::SetDeviceName { r#name: "x".parse().unwrap(), ..Default::default() }));
    let bad = mesh_send(&rename);
    let g = unsafe { lm_kiosk_gate(b, bad.as_ptr(), bad.len(), now, o.as_mut_ptr(), o.len()) };
    assert_eq!(err_code(decode_reply(&o[..g as usize])), "kiosk_locked");
    // Its own idle return is relayed to the group (they wait for it).
    unsafe { lm_kiosk_tick(now + 1, false, false) };
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_000, false, false) } & TICK_REVERT, TICK_REVERT);
    let _ = unsafe { lm_kiosk_revert_due(now as i64 + 10_000, &mut relay) };
    assert!(relay, "the gateway relays its return");
    unsafe { lm_kiosk_reverted(now + 10_000) };
    now += 10_000;

    // D-720 on a member: the relayed play is gated as a visitor's, never persisted, held for
    // the gateway's return; the relayed return lands on its frame.
    let m = SRC_MESH_VISITOR;
    assert!(send(m, now, CMsg::SetBrightness(pb::SetBrightness { r#brightness: 0.9, ..Default::default() })).is_some());
    assert!(unsafe { lm_kiosk_msg_locked() }, "never persisted");
    assert_eq!(err_code(send(m, now, CMsg::SetDeviceName(pb::SetDeviceName::default()))), "kiosk_locked");
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_000, false, false) } & TICK_REVERT, 0, "waits for the gateway");
    let _ = send_frame(m, now + 10_500, &resume(None));
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_500, false, false) } & TICK_REVERT, TICK_REVERT);
    let at = unsafe { lm_kiosk_revert_due(now as i64 + 10_500, &mut relay) };
    assert!(!relay && at == now as i64 + 10_500);
    unsafe { lm_kiosk_reverted(now + 10_500) };
    now += 11_000;
    // Without the gateway's return, a member goes alone after the grace.
    let _ = send(m, now, CMsg::SetBrightness(pb::SetBrightness { r#brightness: 0.8, ..Default::default() }));
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_000 + MESH_GRACE_MS - 1, false, false) } & TICK_REVERT, 0);
    assert_eq!(unsafe { lm_kiosk_tick(now + 10_000 + MESH_GRACE_MS, false, false) } & TICK_REVERT, TICK_REVERT);
    unsafe { lm_kiosk_reverted(now + 10_000 + MESH_GRACE_MS) };
    // The owner's relayed control (the admin session) stays ungated and persisted.
    unsafe { lm_kiosk_internal() };
    assert!(!unsafe { lm_kiosk_msg_locked() });

    // visitor_mesh off: a member takes no visitor play; the gateway relays none.
    let mut u = pb::KioskUnlock::default();
    u.r#secret = "boo".parse().unwrap();
    now += 60_000;
    assert!(status(send(w, now, CMsg::KioskUnlock(u))).r#owner_unlocked);
    let mut off = pb::SetKioskConfig::default();
    off.set_visitor_mesh(false);
    assert!(!status(send(w, now, CMsg::SetKioskConfig(off))).r#visitor_mesh);
    assert_eq!(err_code(send(m, now, CMsg::SetBrightness(pb::SetBrightness::default()))), "kiosk_locked");
    let g = unsafe { lm_kiosk_gate(b, ms.as_ptr(), ms.len(), now, o.as_mut_ptr(), o.len()) };
    assert_eq!(err_code(decode_reply(&o[..g as usize])), "kiosk_locked");

    // D-751: "AI for visitors" off. The lamp refuses a visitor's OWN effect (direct, as a
    // whole-mesh share, or relayed to a member); the kiosk's list still plays, and the
    // owner's session is untouched.
    let mut ai = pb::SetKioskConfig::default();
    ai.set_visitor_ai(false);
    ai.set_visitor_mesh(true);
    let s = status(send(w, now, CMsg::SetKioskConfig(ai)));
    assert!(!s.r#visitor_ai && s.r#visitor_mesh);
    assert!(matches!(send_frame(w, now, &submit_frame("owner-c", GREEN, 1)), Some(SMsg::ResultReady(_))), "the owner's own effect");
    assert!(status(hello(b, now, &[5u8; 16], 3)).r#visitor_ok);
    let own = submit_frame("mine3", GREEN, 1);
    assert_eq!(err_code(send_frame(b, now, &own)), "kiosk_not_allowed");
    assert_ne!(err_code(send(b, now, lse("calm"))), "kiosk_not_allowed", "the kiosk's list still plays");
    assert!(!matches!(brightness(b, now, 0.5), Some(SMsg::Error(_))));
    let share = mesh_send(&own);
    let g = unsafe { lm_kiosk_gate(b, share.as_ptr(), share.len(), now, o.as_mut_ptr(), o.len()) };
    assert_eq!(err_code(decode_reply(&o[..g as usize])), "kiosk_not_allowed");
    assert_eq!(unsafe { lm_kiosk_gate(b, ms.as_ptr(), ms.len(), now, o.as_mut_ptr(), o.len()) }, 0, "a shared brightness still goes");
    assert_eq!(err_code(send_frame(m, now, &own)), "kiosk_not_allowed", "a member refuses it too");
    assert!(!matches!(send(m, now, CMsg::SetBrightness(pb::SetBrightness { r#brightness: 0.6, ..Default::default() })), Some(SMsg::Error(_))));
    // On again: their own effect plays.
    let mut on = pb::SetKioskConfig::default();
    on.set_visitor_ai(true);
    assert!(status(send(w, now, CMsg::SetKioskConfig(on))).r#visitor_ai);
    assert!(matches!(send_frame(b, now, &own), Some(SMsg::ResultReady(_))));
    let _ = (k::EVENT_REVERTED, TICK_PUSH);
}
