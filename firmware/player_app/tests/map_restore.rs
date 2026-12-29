//! A map upload the flash didn't take sends the lamp back to what it has stored (main.cpp
//! fs_map_restore through lm_stored_map_whole / lm_restore_stored / lm_map_forget), as after a
//! restart: the stored map again, or no map when none is stored; a stored file that can't be
//! read back whole is caught first (the map in RAM plays on: never dark). The effect runs on throughout, never restarted. Which failed
//! save restores at all (a newer upload wins, map_superseded doesn't) is map_reply_test's.
//! Own binary: the FFI state is process-global.

use std::ffi::c_void;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_decode_upload_stream, lm_fx_active, lm_fx_shade, lm_fx_update, lm_map_forget, lm_map_led, lm_map_len,
    lm_host_stored_keep, lm_player_handle, lm_player_init, lm_player_replay, lm_restore_stored, lm_stored_map_whole,
    FX_TOPO_CAP,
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

/// A map.pb: LED i at x = i / leds, or 1 - i / leds `reversed` (a shade of x tells them apart).
fn map_frame(map_id: &str, leds: u32, reversed: bool) -> Vec<u8> {
    let mut map = Box::new(pb::OutputMap::default());
    map.r#map_id = map_id.parse().unwrap();
    map.r#led_count = leds as i32;
    for i in 0..leds {
        let mut led = pb::LedEntry { r#id: i as i32, ..Default::default() };
        let x = i as f64 / leds as f64;
        led.r#xyz.extend_from_slice(&[if reversed { 1.0 - x } else { x }, 0.0, 0.0]).unwrap();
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

/// LED `i`'s shade (red byte) at its map position.
fn red_of(i: u32) -> u8 {
    let (mut id, mut xyz) = (0u32, [0f32; 3]);
    assert!(unsafe { lm_map_led(i, &mut id, xyz.as_mut_ptr()) }, "LED {i} has a map position");
    let mut rgb = [0u8; 3];
    assert!(unsafe { lm_fx_shade(i, xyz[0], xyz[1], xyz[2], rgb.as_mut_ptr()) });
    rgb[0]
}

/// Stream `frame` as an upload (or a boot replay) would: its reply.
fn stream(frame: &[u8]) -> SMsg {
    let mut f = File { bytes: frame.to_vec(), at: 0 };
    let mut out = vec![0u8; 1024];
    let n = unsafe {
        lm_decode_upload_stream(13, refill, rewind, &mut f as *mut File as *mut c_void, frame.len(), out.as_mut_ptr(), out.len())
    };
    assert!(n > 0, "decode returned {n}");
    decode(&out[..n as usize])
}

/// The flash kept `frame` as map.pb (the failed save left it).
fn flash_keeps(frame: &[u8]) {
    unsafe { lm_host_stored_keep(0, frame.as_ptr(), frame.len()) };
}

/// lm_restore_stored over the stored file `frame`: its return and the reply, if any.
fn restore(frame: &[u8]) -> (i32, Option<SMsg>) {
    let mut f = File { bytes: frame.to_vec(), at: 0 };
    let mut out = vec![0u8; 1024];
    let n = unsafe {
        lm_restore_stored(13, refill, rewind, &mut f as *mut File as *mut c_void, frame.len(), out.as_mut_ptr(), out.len())
    };
    (n, (n > 0).then(|| decode(&out[..n as usize])))
}

/// A lamp playing an effect over stored map `stored` (None: no map) that then took map
/// "m-new" (x reversed) live, whose save failed.
fn lamp_after_failed_save(leds: u32, stored: Option<&[u8]>) {
    lm_player_init(leds);
    if let Some(frame) = stored {
        assert!(matches!(stream(frame), SMsg::ResultReady(_)));
    }
    let fx = submit("fx-run", "vec3 shade(Led led) { return vec3(led.pos.x, 0.0, 0.0); }");
    let mut out = vec![0u8; 1024];
    let n = unsafe { lm_player_replay(fx.as_ptr(), fx.len(), 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0 && matches!(decode(&out[..n as usize]), SMsg::ResultReady(_)));
    assert!(matches!(stream(&map_frame("m-new", leds, true)), SMsg::ResultReady(_)));
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, leds) });
    assert!(red_of(0) > red_of(leds - 1) + 200, "the new (reversed) map plays from RAM");
}

/// The effect still loaded and active on deck A, the same one (not restarted).
fn effect_runs_on() {
    assert!(unsafe { lm_fx_active() }, "the effect keeps running");
    let SMsg::EffectList(l) = handle(&encode(CMsg::ListEffects(pb::ListEffects::default()))) else {
        panic!("effect_list")
    };
    let a = l.r#effects.iter().find(|e| e.r#deck == 0).expect("deck A loaded");
    assert_eq!(a.r#effect_id.as_str(), "fx-run");
    assert!(a.r#active);
}

/// A topology for `map_id`: accepted only against the map the player holds as stored.
fn topology_for(map_id: &str) -> SMsg {
    let mut t = pb::Topology::default();
    t.r#map_id = map_id.parse().unwrap();
    let mut s = pb::SubmitTopology::default();
    s.set_topology(t);
    let frame = encode(CMsg::SubmitTopology(s));
    let mut f = File { bytes: frame.clone(), at: 0 };
    let mut out = vec![0u8; 1024];
    let n = unsafe {
        lm_decode_upload_stream(16, refill, rewind, &mut f as *mut File as *mut c_void, frame.len(), out.as_mut_ptr(), out.len())
    };
    assert!(n > 0);
    decode(&out[..n as usize])
}

#[test]
fn a_failed_save_goes_back_to_what_is_stored() {
    let leds = 512u32.min(FX_TOPO_CAP as u32);
    let stored = map_frame("m-stored", leds, false);

    // 1. The stored map again: same LEDs, its positions, the effect never restarted.
    lamp_after_failed_save(leds, Some(&stored));
    flash_keeps(&stored);
    assert!(unsafe { lm_stored_map_whole() }, "the stored map reads back whole");
    let (n, reply) = restore(&stored);
    assert!(n > 0 && matches!(reply, Some(SMsg::ResultReady(_))), "restore returned {n}");
    assert_eq!(unsafe { lm_map_len() }, leds);
    assert!(unsafe { lm_fx_update(0.033, 0.033, 0, leds) });
    assert!(red_of(leds - 1) > red_of(0) + 200, "the stored map plays again");
    effect_runs_on();
    assert!(matches!(topology_for("m-stored"), SMsg::ResultReady(_)), "the stored map is the player's map");

    // 2. Nothing stored before: no map, exactly as after a restart without one.
    lamp_after_failed_save(leds, None);
    unsafe { lm_map_forget() };
    assert_eq!(unsafe { lm_map_len() }, 0, "no map");
    let (mut id, mut xyz) = (0u32, [0f32; 3]);
    assert!(!unsafe { lm_map_led(0, &mut id, xyz.as_mut_ptr()) }, "no LED has a map position");
    effect_runs_on();
    let SMsg::Error(e) = topology_for("m-new") else { panic!("a topology for the dropped map must be refused") };
    assert_eq!(e.r#code.as_str(), "unknown_map");
    // ...and a fresh lamp says the same
    lm_player_init(leds);
    assert_eq!(unsafe { lm_map_len() }, 0);
    let SMsg::Error(e) = topology_for("m-new") else { panic!("fresh lamp: unknown_map") };
    assert_eq!(e.r#code.as_str(), "unknown_map");

    // 3. The stored file can't be read back whole: caught before anything changes (main.cpp
    // then doesn't restore), the map in RAM plays on.
    lamp_after_failed_save(leds, Some(&stored));
    flash_keeps(&stored[..stored.len() / 2]);
    assert!(!unsafe { lm_stored_map_whole() }, "a cut map.pb doesn't read back whole");
    assert_eq!(unsafe { lm_map_len() }, leds, "not dark: still a map");
    assert!(unsafe { lm_fx_update(0.066, 0.033, 0, leds) });
    assert!(red_of(0) > red_of(leds - 1) + 200, "the map in RAM plays on");
    effect_runs_on();
}
