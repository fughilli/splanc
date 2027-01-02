//! Kiosk mode (kiosk_ffi.rs): the lock and the handlers read a message the same way. A message is
//! exactly one ClientMessage arm.
//! Own binary: the FFI state is process-global.

use base64::Engine;
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::kiosk_ffi::{lm_kiosk_enabled, lm_kiosk_gate, SRC_WSS};
use ledmapper_player_ffi::one_arm::{lm_way_out_ask, one_arm};
use ledmapper_player_ffi::{lm_device_name, lm_player_handle, lm_player_init};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 1024>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

/// Every message the app builds (web's golden frames, protobuf-es) is one arm.
#[test]
fn what_the_app_sends_is_one_arm() {
    let json: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(std::env::var("GOLDEN_PROTO_FRAMES").unwrap()).unwrap()).unwrap();
    let mut n = 0;
    for f in json["frames"].as_array().unwrap().iter().filter(|f| f["direction"] == "client") {
        let b = base64::engine::general_purpose::STANDARD.decode(f["frameB64"].as_str().unwrap()).unwrap();
        assert!(one_arm(&b).is_some(), "{}", f["type"]);
        n += 1;
    }
    assert!(n > 20, "{n} frames");
}

#[test]
fn one_arm_is_the_whole_frame() {
    assert_eq!(one_arm(&[0x0a, 0x00]), Some(1));
    assert_eq!(one_arm(&[0xda, 0x01, 0x02, 0x0a, 0x00]), Some(27));
    for bad in [
        &[][..],
        &[0x0a],                               // no length
        &[0x0a, 0x01],                         // cut short
        &[0x0a, 0x00, 0x0a, 0x00],             // twice
        &[0x0a, 0x00, 0xda, 0x01, 0x00],       // another behind it
        &[0x08, 0x01],                         // not length-delimited
        &[0x02, 0x00],                         // field 0
        &[0x0a, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00], // endless length
        &[0xfa, 0xff, 0xff, 0xff, 0xff, 0x0f, 0x00], // a field number beyond 32 bits
        &[0xd2, 0x85, 0x80, 0x80, 0x10, 0x00], // one beyond protobuf's 2^29 - 1, 90 if cut to 32 bits
    ] {
        assert_eq!(one_arm(bad), None, "{bad:02x?}");
    }
}

/// What a transport does: the gate, then the handler. The reply, or None for none.
fn send(frame: &[u8]) -> Option<SMsg> {
    let mut out = vec![0u8; 4096];
    let g = unsafe { lm_kiosk_gate(SRC_WSS, frame.as_ptr(), frame.len(), 1000, out.as_mut_ptr(), out.len()) };
    assert!(g >= 0);
    let n = if g > 0 {
        g
    } else {
        unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 1000, 1000, out.as_mut_ptr(), out.len()) }
    };
    if n <= 0 {
        return None;
    }
    let mut r = pb::ServerMessage::default();
    r.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    r.r#msg
}

fn refused(r: Option<SMsg>, code: &str) -> bool {
    matches!(r, Some(SMsg::Error(e)) if e.r#code.as_str() == code)
}

fn locked(r: Option<SMsg>) -> bool {
    refused(r, "kiosk_locked")
}

fn rename(to: &str) -> Vec<u8> {
    encode(CMsg::SetDeviceName(pb::SetDeviceName { r#name: to.parse().unwrap(), ..Default::default() }))
}

fn name() -> String {
    let mut b = [0u8; 33];
    let n = unsafe { lm_device_name(b.as_mut_ptr(), b.len()) };
    String::from_utf8(b[..n.max(0) as usize].to_vec()).unwrap()
}

#[test]
fn a_locked_lamp_takes_one_arm_per_message() {
    lm_player_init(1);
    let hello = encode(CMsg::Hello(pb::Hello::default()));
    send(&rename("Owner"));
    assert_eq!(name(), "Owner");

    // (Kiosk mode needs something to show.)
    let fxb = ledmapper_fx_compiler::compile("void update() {}\nvec3 shade(Led led) { return vec3(0.5); }\n").expect("compiles").fxb;
    let field = |k: u8, b: &[u8]| [&[k, b.len() as u8 | 0x80, (b.len() >> 7) as u8], b].concat();
    let body = [field(0x0a, b"show"), field(0x12, &fxb), vec![0x18, 0x01]].concat();
    send(&[&[0xaa, 0x01, body.len() as u8 | 0x80, (body.len() >> 7) as u8], &body[..]].concat()); // submit_effect (21)
    let mut c = pb::SetKioskConfig::default();
    c.set_enabled(true);
    c.set_owner_secret(micropb::heapless::String::try_from("correct horse").unwrap());
    send(&encode(CMsg::SetKioskConfig(c)));
    assert!(unsafe { lm_kiosk_enabled() });

    // As it was: a visitor's hello passes, a rename doesn't.
    assert!(!locked(send(&hello)));
    assert!(locked(send(&rename("Visitor"))));

    // An effect upload carries a submit_effect, and is asked again once it is whole (main.cpp
    // dispatch_upload): playing one is a visitor's, storing one isn't.
    let submit = |store: bool| {
        let mut body = [field(0x0a, b"mine"), field(0x12, &fxb), vec![0x18, 0x01]].concat();
        if store {
            body.extend([5 << 3, 0x01]);
        }
        [&[0xaa, 0x01, body.len() as u8 | 0x80, (body.len() >> 7) as u8], &body[..]].concat()
    };
    let gate = |f: &[u8]| {
        let mut out = vec![0u8; 512];
        unsafe { lm_kiosk_gate(SRC_WSS, f.as_ptr(), f.len(), 1000, out.as_mut_ptr(), out.len()) }
    };
    assert_eq!(gate(&submit(false)), 0);
    assert!(gate(&submit(true)) > 0 && locked(send(&submit(true))));

    // No room for the reply: refused, and nothing
    // written past the buffer.
    for frame in [rename("Visitor"), submit(true), [hello.clone(), rename("Visitor")].concat()] {
        let need = gate(&frame) as usize;
        for cap in 0..need {
            let mut out = vec![0xEEu8; 512];
            let g = unsafe { lm_kiosk_gate(SRC_WSS, frame.as_ptr(), frame.len(), 1000, out.as_mut_ptr(), cap) };
            assert!(g < 0, "{cap} of {need}: {g}");
            assert!(out[cap..].iter().all(|b| *b == 0xEE));
        }
        assert!(unsafe { lm_kiosk_gate(SRC_WSS, frame.as_ptr(), frame.len(), 1000, core::ptr::null_mut(), 0) } < 0);
    }

    // Two arms.
    for two in [[hello.clone(), rename("Visitor")].concat(), [rename("Visitor"), hello.clone()].concat()] {
        let r = send(&two);
        assert_eq!(name(), "Owner");
        assert!(refused(r, "bad_message"));
    }
    // Something else in front or behind, or cut short.
    for odd in [
        [vec![0x08, 0x01], rename("Visitor")].concat(),
        [hello.clone(), vec![0x08, 0x01]].concat(),
        [hello.clone(), rename("Visitor"), hello.clone()].concat(),
        rename("Visitor")[..5].to_vec(),
    ] {
        send(&odd);
        assert_eq!(name(), "Owner", "{odd:02x?}");
    }

    // The owner unlocks: everything as without a kiosk.
    let mut u = pb::KioskUnlock::default();
    u.r#secret = "correct horse".parse().unwrap();
    send(&encode(CMsg::KioskUnlock(u)));
    send(&rename("New"));
    assert_eq!(name(), "New");
    // One arm per message holds for the owner too.
    assert!(refused(send(&[hello, rename("Two")].concat()), "bad_message"));
    assert_eq!(name(), "New");
}

/// What a locked kiosk lets through while the way out of an old mesh is open: reading the mesh's
/// state, leave and provision. No other mesh command, nothing beside them, no other message.
#[test]
fn the_way_out_needs_three_messages_only() {
    let ask = |f: &[u8]| unsafe { lm_way_out_ask(f.as_ptr(), f.len()) };
    // ClientMessage arm 101 (mesh_admin) with `body`; keys and lengths as protobuf writes them.
    let arm = |n: u32, body: &[u8]| {
        let k = n << 3 | 2;
        let mut f = if k < 0x80 { vec![k as u8] } else { vec![k as u8 | 0x80, (k >> 7) as u8] };
        if body.len() > 127 {
            f.push(body.len() as u8 | 0x80);
        }
        f.push(if body.len() > 127 { (body.len() >> 7) as u8 } else { body.len() as u8 });
        f.extend_from_slice(body);
        f
    };
    assert!(ask(&arm(100, &[])) && ask(&arm(100, &[0x08, 0x01])));
    assert!(ask(&arm(101, &arm(5, &[]))), "leave");
    assert!(ask(&arm(101, &arm(1, &[7; 40]))) && ask(&arm(101, &arm(1, &[7; 170]))), "provision");
    for op in [2, 3, 4, 6, 7, 8, 9, 10] {
        assert!(!ask(&arm(101, &arm(op, &[7; 9]))), "op {op}");
    }
    let two = [arm(5, &[]), arm(8, &[8, 1])].concat();
    assert!(!ask(&arm(101, &two)) && !ask(&arm(101, &[])));
    let beside = [arm(101, &arm(5, &[])), arm(30, b"x")].concat();
    assert!(!ask(&beside));
    for n in (1..=200).filter(|n| ![100, 101].contains(n)) {
        assert!(!ask(&arm(n, &arm(5, &[]))), "arm {n}");
    }
    assert!(!ask(&[]) && !ask(&[0xff; 12]) && !unsafe { lm_way_out_ask(core::ptr::null(), 4) });
}
