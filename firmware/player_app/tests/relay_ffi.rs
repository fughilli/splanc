//! The C6 front end's relay staticlib (relay_ffi.rs): routing reads (the arm, a rename's
//! name), the arms it answers itself (the Wi-Fi policy), and its mDNS identity.

use std::ffi::CString;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_relay_ffi::{
    lm_envelope_arm, lm_fx_check_effect, lm_mdns_announce, lm_relay_chunk_ack, lm_relay_device_name, lm_relay_frame_len,
    lm_relay_local, lm_relay_set_identity, lm_relay_storage_lost_info, lm_relay_upload_chunk, LmRelayChunk, MODE_FIXED, UPLOAD_KIND_EFFECT,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

fn frame(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 1024>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn arm(f: &[u8]) -> i32 {
    unsafe { lm_envelope_arm(f.as_ptr(), f.len()) }
}

#[test]
fn reads_the_arm_of_any_message() {
    assert_eq!(arm(&frame(CMsg::Hello(Default::default()))), 1);
    assert_eq!(arm(&frame(CMsg::GetTlsInfo(Default::default()))), 45);
    assert_eq!(arm(&frame(CMsg::GetOtaStatus(Default::default()))), 74);
    assert_eq!(arm(&frame(CMsg::GetWifiPolicy(Default::default()))), 91);
    assert_eq!(arm(&[]), -1);
    assert_eq!(arm(&[0x80, 0x80, 0x80, 0x80, 0x80, 0x80]), -1, "an unterminated key");
}

#[test]
fn takes_a_renames_name_and_nothing_else() {
    let mut name = pb::SetDeviceName::default();
    name.r#name.push_str("Kitchen \"lamp\"").unwrap();
    let f = frame(CMsg::SetDeviceName(name));
    let mut out = [0u8; 33];
    let n = unsafe { lm_relay_device_name(f.as_ptr(), f.len(), out.as_mut_ptr(), out.len()) };
    assert_eq!(&out[..n as usize], b"Kitchen \"lamp\"");
    assert_eq!(out[n as usize], 0, "NUL-terminated");

    // Truncated to the buffer, still terminated.
    let mut small = [0xffu8; 8];
    let n = unsafe { lm_relay_device_name(f.as_ptr(), f.len(), small.as_mut_ptr(), small.len()) };
    assert_eq!((n, &small[..]), (7, &b"Kitchen\0"[..]));

    let hello = frame(CMsg::Hello(Default::default()));
    assert_eq!(unsafe { lm_relay_device_name(hello.as_ptr(), hello.len(), out.as_mut_ptr(), out.len()) }, -1);
}

fn local(f: &[u8]) -> Option<pb::WifiPolicyState> {
    let mut out = vec![0u8; 512];
    let n = unsafe { lm_relay_local(f.as_ptr(), f.len(), out.as_mut_ptr(), out.len()) };
    if n == -1 {
        return None;
    }
    assert!(n > 0, "lm_relay_local returned {n}");
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    match reply.r#msg {
        Some(SMsg::WifiPolicyState(s)) => Some(s),
        other => panic!("wifi_policy_state expected, got {other:?}"),
    }
}

#[test]
fn answers_the_wifi_policy_and_forwards_the_rest() {
    let get = frame(CMsg::GetWifiPolicy(Default::default()));
    assert!(local(&get).is_some(), "get_wifi_policy is the front end's");

    let mut set = pb::SetWifiPolicy::default();
    set.set_mode(pb::WifiMode::Fixed);
    set.set_interval_s(120);
    let s = local(&frame(CMsg::SetWifiPolicy(set))).expect("set_wifi_policy is the front end's");
    assert_eq!((s.r#mode.0, s.r#interval_s), (MODE_FIXED as i32, 120));

    // Everything else (here: player messages) is the P4's.
    for m in [
        CMsg::Hello(Default::default()),
        CMsg::GetTlsInfo(Default::default()),
        CMsg::GetOtaStatus(Default::default()),
        CMsg::SetDeviceName(Default::default()),
        CMsg::ListEffects(Default::default()),
    ] {
        assert!(local(&frame(m)).is_none());
    }
}

#[test]
fn mdns_announces_the_identity_it_was_given() {
    let (mac, name, fw, tls) = (
        CString::new("AA:BB:CC:DD:EE:FF").unwrap(),
        CString::new("Hall Lamp").unwrap(),
        CString::new("1.2.3").unwrap(),
        CString::new("ready").unwrap(),
    );
    unsafe { lm_relay_set_identity(mac.as_ptr(), name.as_ptr(), fw.as_ptr(), tls.as_ptr()) };
    let mut out = vec![0u8; 1024];
    let n = unsafe { lm_mdns_announce([192, 168, 1, 7].as_ptr(), out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "announce returned {n}");
    let a = &out[..n as usize];
    let has = |needle: &[u8]| a.windows(needle.len()).any(|w| w == needle);
    assert!(has(b"Hall Lamp"), "instance name");
    assert!(has(b"id=AA:BB:CC:DD:EE:FF"), "TXT id");
    assert!(has(b"fw=1.2.3"), "TXT fw");
    assert!(has(b"tls=ready"), "TXT tls");
    assert!(has(&[192, 168, 1, 7]), "A record");

    // A rename keeps the rest.
    let renamed = CString::new("Den Lamp").unwrap();
    unsafe { lm_relay_set_identity(std::ptr::null(), renamed.as_ptr(), std::ptr::null(), std::ptr::null()) };
    let n = unsafe { lm_mdns_announce([192, 168, 1, 7].as_ptr(), out.as_mut_ptr(), out.len()) };
    let a = &out[..n as usize];
    let has = |needle: &[u8]| a.windows(needle.len()).any(|w| w == needle);
    assert!(has(b"Den Lamp") && !has(b"Hall Lamp") && has(b"fw=1.2.3"));
}

// -- the mesh gateway's reads (relay_main.cpp mesh_send / mesh_upload) -------------------

fn varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

/// Field `field` as a length-delimited value.
fn ld(field: u32, body: &[u8]) -> Vec<u8> {
    let mut o = Vec::new();
    varint(u64::from(field) << 3 | 2, &mut o);
    varint(body.len() as u64, &mut o);
    o.extend_from_slice(body);
    o
}

fn uint(field: u32, v: u64) -> Vec<u8> {
    let mut o = Vec::new();
    varint(u64::from(field) << 3, &mut o);
    varint(v, &mut o);
    o
}

/// ClientMessage{submit_effect{effect_id, fxb, store}} (arm 21; effect_id 1, fxb 2, store 5).
fn submit_effect(fxb: &[u8], store: bool) -> Vec<u8> {
    let mut b = ld(1, b"fx1");
    b.extend(ld(2, fxb));
    if store {
        b.extend(uint(5, 1));
    }
    ld(21, &b)
}

/// ClientMessage{mesh_send{op_id, inner}} (arm 99: op_id 1, inner 3).
fn mesh_send(inner: &[u8]) -> Vec<u8> {
    let mut b = uint(1, 7);
    b.extend(ld(3, inner));
    ld(99, &b)
}

#[test]
fn reads_an_upload_window_in_place() {
    // A whole-mesh effect bigger than one window: the mesh_send's first bytes ride seq 0.
    let ms = mesh_send(&submit_effect(&vec![0x5a; 6000], false));
    assert_eq!(arm(&ms), 99);
    let head = &ms[..4096];
    let mut chunk = uint(1, 42);
    chunk.extend(uint(2, 0));
    chunk.extend(uint(4, u64::from(UPLOAD_KIND_EFFECT)));
    chunk.extend(ld(5, head));
    let f = ld(29, &chunk);
    let mut c = LmRelayChunk::default();
    assert_eq!(unsafe { lm_relay_upload_chunk(f.as_ptr(), f.len(), &mut c) }, 1);
    assert_eq!((c.upload_id, c.seq, c.kind, c.last, c.payload_len), (42, 0, UPLOAD_KIND_EFFECT, 0, 4096));
    let p = &f[c.payload_off as usize..(c.payload_off + c.payload_len) as usize];
    assert_eq!(p, head, "the payload, located in the frame");
    // The reassembled frame's length, from the window's first bytes.
    assert_eq!(unsafe { lm_relay_frame_len(p.as_ptr(), p.len()) } as usize, ms.len());
    assert_eq!(arm(p), 99, "the router sees a mesh_send in the first window");

    // The last window.
    let mut chunk = uint(1, 42);
    chunk.extend(uint(2, 1));
    chunk.extend(uint(3, 1));
    chunk.extend(uint(4, u64::from(UPLOAD_KIND_EFFECT)));
    chunk.extend(ld(5, &ms[4096..]));
    let f = ld(29, &chunk);
    assert_eq!(unsafe { lm_relay_upload_chunk(f.as_ptr(), f.len(), &mut c) }, 1);
    assert_eq!((c.seq, c.last, c.payload_len as usize), (1, 1, ms.len() - 4096));

    // Anything else is not a window.
    let hello = frame(CMsg::Hello(Default::default()));
    assert_eq!(unsafe { lm_relay_upload_chunk(hello.as_ptr(), hello.len(), &mut c) }, 0);
    assert_eq!(unsafe { lm_relay_upload_chunk(std::ptr::null(), 0, &mut c) }, 0);
}

#[test]
fn frame_len_needs_the_key_and_length() {
    let ms = mesh_send(&submit_effect(&[1, 2, 3], false));
    assert_eq!(unsafe { lm_relay_frame_len(ms.as_ptr(), ms.len()) } as usize, ms.len());
    assert_eq!(unsafe { lm_relay_frame_len(ms.as_ptr(), 2) }, 0, "the length not in yet");
    let v = uint(1, 5); // a varint arm: no length
    assert_eq!(unsafe { lm_relay_frame_len(v.as_ptr(), v.len()) }, 0);
    assert_eq!(unsafe { lm_relay_frame_len(std::ptr::null(), 0) }, 0);
}

#[test]
fn acks_a_window() {
    let mut out = [0u8; 32];
    let n = unsafe { lm_relay_chunk_ack(42, 3, out.as_mut_ptr(), out.len()) };
    assert!(n > 0);
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("chunk_ack decodes");
    match reply.r#msg {
        Some(SMsg::ChunkAck(a)) => assert_eq!((a.r#upload_id, a.r#seq), (42, 3)),
        other => panic!("expected chunk_ack, got {other:?}"),
    }
    assert_eq!(unsafe { lm_relay_chunk_ack(1, 1, out.as_mut_ptr(), 3) }, -2);
}

#[test]
fn reports_its_own_lost_storage() {
    assert_eq!(arm(&frame(CMsg::GetStorage(Default::default()))), 174);
    assert_eq!(arm(&frame(CMsg::ResetStorage(Default::default()))), 177);
    let mut out = [0u8; 32];
    let n = unsafe { lm_relay_storage_lost_info(out.as_mut_ptr(), out.len()) };
    let mut m = pb::ServerMessage::default();
    m.decode_from_bytes(&out[..n as usize]).unwrap();
    assert!(matches!(m.r#msg, Some(SMsg::StorageInfo(s)) if s.r#unavailable && s.r#link_only && s.r#total_bytes == 0));
    assert_eq!(unsafe { lm_relay_storage_lost_info(out.as_mut_ptr(), 1) }, -2);
}

#[test]
fn checks_a_shared_effect_as_the_p4_would_take_it() {
    let check = |f: &[u8], store_ok: bool| unsafe { lm_fx_check_effect(f.as_ptr(), f.len(), store_ok) };
    assert_eq!(check(&submit_effect(&[1, 2, 3], false), false), 0, "loads");
    assert_eq!(check(&submit_effect(&[], false), false), 1, "no program");
    assert_eq!(check(&submit_effect(&vec![0; 16 * 1024 + 1], false), false), 2, "past the P4's 16 KiB");
    assert_eq!(check(&submit_effect(&[1], true), false), 1, "a store share where none is asked");
    assert_eq!(check(&submit_effect(&[1], true), true), 0);
    assert_eq!(check(&frame(CMsg::Hello(Default::default())), false), 1, "not an effect");
}
