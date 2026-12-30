//! A lamp that boots with a stored map and a stored, activated deck-A effect renders that
//! effect over that map without a fresh submit_map: what main.cpp's fs_begin_and_restore
//! does at boot (the map streamed off flash through lm_decode_upload_stream, then fx.pb
//! replayed through lm_player_replay), with nothing sent by an app. Own binary: the FFI
//! state is process-global.

use std::ffi::c_void;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_decode_upload_stream, lm_fx_active, lm_fx_shade, lm_fx_update, lm_map_led, lm_map_len, lm_player_handle,
    lm_player_init, lm_player_replay, FX_TOPO_CAP,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 262144>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

fn len_field(field: u32, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    varint(&mut out, (field as u64) << 3 | 2);
    varint(&mut out, body.len() as u64);
    out.extend_from_slice(body);
    out
}

/// The persisted fx.pb: ClientMessage{submit_effect{effect_id, fxb, activate, deck 0}}.
fn submit(effect_id: &str, src: &str) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, effect_id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]);
    len_field(21, &body)
}

/// The persisted map.pb: LED i at x = i / leds (so a shade of x tells LEDs apart).
fn map_frame(map_id: &str, leds: u32) -> Vec<u8> {
    let mut map = Box::new(pb::OutputMap::default());
    map.r#map_id = map_id.parse().unwrap();
    map.r#led_count = leds as i32;
    for i in 0..leds {
        let mut led = pb::LedEntry { r#id: i as i32, ..Default::default() };
        led.r#xyz.extend_from_slice(&[i as f64 / leds as f64, 0.0, 0.0]).unwrap();
        map.r#leds.push(led).unwrap();
    }
    let mut s = pb::SubmitMap::default();
    s.set_map(*map);
    encode(CMsg::SubmitMap(s))
}

/// A file being streamed, as main.cpp's upload_refill / upload_rewind see it.
struct File {
    bytes: Vec<u8>,
    at: usize,
}

extern "C" fn refill(ctx: *mut c_void, buf: *mut u8, cap: usize) -> usize {
    // SAFETY: ctx is the test's File; buf has cap writable bytes (lm_decode_upload_stream).
    unsafe {
        let f = &mut *(ctx as *mut File);
        let n = cap.min(f.bytes.len() - f.at);
        core::ptr::copy_nonoverlapping(f.bytes[f.at..].as_ptr(), buf, n);
        f.at += n;
        n
    }
}

extern "C" fn rewind(ctx: *mut c_void) {
    // SAFETY: ctx is the test's File.
    unsafe { (*(ctx as *mut File)).at = 0 };
}

fn decode(out: &[u8]) -> SMsg {
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(out).expect("reply decodes");
    reply.r#msg.expect("reply has an arm")
}

fn handle(frame: &[u8]) -> SMsg {
    let mut out = vec![0u8; 8192];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 1000, 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "handle returned {n}");
    decode(&out[..n as usize])
}

/// The colour (red byte) LED `i` shows this frame, shaded at its stored map position.
fn red_of(i: u32) -> u8 {
    let (mut id, mut xyz) = (0u32, [0f32; 3]);
    assert!(unsafe { lm_map_led(i, &mut id, xyz.as_mut_ptr()) }, "LED {i} has a map position");
    let mut rgb = [0u8; 3];
    assert!(unsafe { lm_fx_shade(i, xyz[0], xyz[1], xyz[2], rgb.as_mut_ptr()) });
    rgb[0]
}

#[test]
fn boot_with_stored_map_and_effect_renders_it() {
    let leds = 1277u32.min(FX_TOPO_CAP as u32);
    lm_player_init(leds);

    // fs_begin_and_restore: map.pb streamed, then fx.pb replayed. No app message at all.
    let mut f = File { bytes: map_frame("m-boot", leds), at: 0 };
    let total = f.bytes.len();
    let mut out = vec![0u8; 1024];
    let n = unsafe {
        lm_decode_upload_stream(
            13, // ClientMessage.submit_map
            refill,
            rewind,
            &mut f as *mut File as *mut c_void,
            total,
            out.as_mut_ptr(),
            out.len(),
        )
    };
    assert!(n > 0);
    assert!(matches!(decode(&out[..n as usize]), SMsg::ResultReady(_)), "the stored map restores");
    let fx = submit("fx-boot", "vec3 shade(Led led) { return vec3(led.pos.x, 0.0, 0.0); }");
    let n = unsafe { lm_player_replay(fx.as_ptr(), fx.len(), 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0);
    assert!(matches!(decode(&out[..n as usize]), SMsg::ResultReady(_)), "the stored effect restores");

    // The renderer has both: the effect is the active show, every map LED has its position.
    assert_eq!(unsafe { lm_map_len() }, leds, "the stored map binds to the renderer at boot");
    assert!(unsafe { lm_fx_active() }, "the stored activated effect is what renders at boot");
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, leds) });
    let (first, last) = (red_of(0), red_of(leds - 1));
    assert!(last > first + 200, "shaded over the stored positions (x: {first} .. {last})");

    // And the device says so: deck A holds it, active, and the perf identity names it.
    let SMsg::EffectList(l) = handle(&encode(CMsg::ListEffects(pb::ListEffects::default()))) else {
        panic!("effect_list")
    };
    let a = l.r#effects.iter().find(|e| e.r#deck == 0).expect("deck A loaded");
    assert_eq!(a.r#effect_id.as_str(), "fx-boot");
    assert!(a.r#active);
    let SMsg::PerfReport(p) = handle(&encode(CMsg::GetPerfReport(pb::GetPerfReport::default()))) else {
        panic!("perf_report")
    };
    assert_eq!(p.r#effect_id.as_str(), "fx-boot");
}
