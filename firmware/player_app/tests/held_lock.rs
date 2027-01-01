//! Kiosk mode and an upload held for its start ("fx_hold"): whether it is kept over a restart
//! goes by who sent that upload.
//! Own binary: the FFI state is process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::kiosk_ffi::{lm_kiosk_enabled, lm_kiosk_gate, lm_kiosk_msg_locked, SRC_BLE, SRC_MESH_VISITOR, SRC_WSS};
use ledmapper_player_ffi::{
    lm_fx_direct_take, lm_fx_hold, lm_fx_staged_apply, lm_player_handle, lm_player_init, lm_sched_apply,
};
use micropb::{MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 1024>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v > 0x7f {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(field: u32, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    varint(&mut out, (field as u64) << 3 | 2);
    varint(&mut out, body.len() as u64);
    out.extend_from_slice(body);
    out
}

/// submit_effect{effect_id, fxb, activate, hold: true}.
fn held(id: &str) -> Vec<u8> {
    submit(id, true)
}

fn submit(id: &str, hold: bool) -> Vec<u8> {
    let src = "uniform float v : 0.0 .. 1.0 = 0.5;\nvoid update() {}\nvec3 shade(Led led) { return vec3(v); }\n";
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1, 8 << 3, u8::from(hold)]);
    len_field(21, &body)
}

/// set_effect{effect_id}: loads the held one now.
fn start(id: &str) -> Vec<u8> {
    len_field(22, &len_field(1, id.as_bytes()))
}

/// The gate as a transport calls it: true = let through.
fn gate(src: u8, frame: &[u8], now: u32) -> bool {
    let mut out = [0u8; 256];
    unsafe { lm_kiosk_gate(src, frame.as_ptr(), frame.len(), now, out.as_mut_ptr(), out.len()) == 0 }
}

fn handle(src: u8, frame: &[u8], now: u32) {
    assert!(gate(src, frame, now), "let through");
    let mut out = vec![0u8; 4096];
    let t = i64::from(now);
    unsafe { lm_player_handle(frame.as_ptr(), frame.len(), t, t, out.as_mut_ptr(), out.len()) };
}

/// `src` uploads `frame` to hold and starts it, then `then` sends a message, then loopTask
/// takes the outcome: is the upload kept?
fn kept(src: u8, id: &str, then: u8, now: u32) -> bool {
    let frame = held(id);
    assert!(gate(src, &frame, now));
    let mut out = vec![0u8; 4096];
    let (mut k, mut replaced) = (0u32, core::ptr::null());
    unsafe {
        lm_fx_hold(frame.as_ptr(), frame.len(), now.into(), out.as_mut_ptr(), out.len(), &mut k, &mut replaced)
    };
    assert_eq!(k, 1, "held");
    handle(src, &start(id), now + 10);
    if unsafe { lm_sched_apply(i64::from(now) + 20) } & 8 != 0 {
        unsafe { lm_fx_staged_apply() };
    }
    handle(then, &encode(CMsg::Hello(pb::Hello::default())), now + 30);
    let (mut f, mut n, mut persist) = (core::ptr::null(), 0usize, 0u32);
    assert_eq!(unsafe { lm_fx_direct_take(&mut f, &mut n, &mut persist) }, 1, "loaded");
    persist == 1
}

#[test]
fn a_held_upload_goes_by_its_sender() {
    lm_player_init(1);
    assert!(kept(SRC_WSS, "plain", SRC_WSS, 1_000), "no kiosk: kept");

    let mut c = pb::SetKioskConfig::default();
    c.set_enabled(true);
    c.set_visitor_ai(true);
    c.set_visitor_mesh(true);
    c.set_owner_secret(micropb::heapless::String::try_from("correct horse").unwrap());
    handle(SRC_WSS, &encode(CMsg::SetKioskConfig(c)), 2_000);
    assert!(unsafe { lm_kiosk_enabled() });
    // The owner on Bluetooth, a visitor on Wi-Fi.
    let mut u = pb::KioskUnlock::default();
    u.r#secret = "correct horse".parse().unwrap();
    handle(SRC_BLE, &encode(CMsg::KioskUnlock(u)), 2_100);

    assert!(!kept(SRC_WSS, "visitor", SRC_WSS, 3_000));
    assert!(!kept(SRC_WSS, "visitor2", SRC_BLE, 4_000), "the owner's message in between keeps nothing");
    assert!(kept(SRC_BLE, "owner", SRC_BLE, 5_000));
    assert!(kept(SRC_BLE, "owner2", SRC_WSS, 6_000), "a visitor's message in between loses nothing");
    // A visitor of another lamp of the group, relayed by the mesh.
    assert!(!kept(SRC_MESH_VISITOR, "relayed", SRC_BLE, 7_000));

    // Loaded at once: main.cpp writes nothing after a message with this mark (persist_if_upload).
    for (src, visitor) in [(SRC_WSS, true), (SRC_MESH_VISITOR, true), (SRC_BLE, false)] {
        assert!(gate(src, &submit("now", false), 8_000));
        assert_eq!(unsafe { lm_kiosk_msg_locked() }, visitor, "source {src}");
    }
}
