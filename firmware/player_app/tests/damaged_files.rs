//! The storage mounts, but a file in it holds the wrong bytes (#2041): littlefs checks its
//! metadata, not the contents of a file, so a worn or overwritten flash block reaches the boot
//! replay as it is. Whatever is in map.pb and fx.pb, the start must go on: a panic here would
//! be a restart loop. Own binary: the FFI state is process-global.

use std::ffi::c_void;

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_decode_upload_stream, lm_envelope_arm, lm_fx_shade, lm_fx_update, lm_map_led, lm_map_len, lm_player_handle,
    lm_player_init, lm_player_replay,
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

/// main.cpp fs_replay: the envelope's arm picks the streamed or the one-pass decode. True: the
/// lamp took it (result_ready, field 8); anything else is what fs_replay_done reports as lost.
fn replay(bytes: &[u8]) -> bool {
    let mut out = vec![0u8; 8192];
    let arm = unsafe { lm_envelope_arm(bytes.as_ptr(), bytes.len().min(8)) };
    let n = if arm == 13 || arm == 16 {
        let mut f = File { bytes: bytes.to_vec(), at: 0 };
        let ctx = &mut f as *mut File as *mut c_void;
        unsafe { lm_decode_upload_stream(arm, refill, rewind, ctx, bytes.len(), out.as_mut_ptr(), out.len()) }
    } else {
        unsafe { lm_player_replay(bytes.as_ptr(), bytes.len(), 1000, out.as_mut_ptr(), out.len()) }
    };
    n > 0 && unsafe { lm_envelope_arm(out.as_ptr(), n as usize) } == 8
}

/// One frame over whatever map and effect the replay left.
fn render(leds: u32) {
    unsafe {
        if !lm_fx_update(0.0, 0.033, 0, leds) {
            return;
        }
        for i in 0..lm_map_len().min(leds) {
            let (mut id, mut xyz, mut rgb) = (0u32, [0f32; 3], [0u8; 3]);
            if lm_map_led(i, &mut id, xyz.as_mut_ptr()) {
                lm_fx_shade(i, xyz[0], xyz[1], xyz[2], rgb.as_mut_ptr());
            }
        }
    }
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

/// `good` with one kind of damage: flipped bits, random bytes, a flash block (or its tail) of
/// one value, a file cut short.
fn damaged(good: &[u8], r: &mut Rng, kind: usize) -> Vec<u8> {
    let mut b = good.to_vec();
    match kind {
        0 => {
            let at = r.below(b.len());
            b[at] ^= 1 << r.below(8);
        }
        1 => {
            for _ in 0..8 {
                let at = r.below(b.len());
                b[at] = r.below(256) as u8;
            }
        }
        2 => {
            let from = r.below(b.len());
            let fill = [0x00, 0xFF, b'Z'][r.below(3)];
            b[from..].fill(fill);
        }
        3 => b.fill([0x00, 0xFF, b'Z'][r.below(3)]),
        _ => b.truncate(1 + r.below(good.len())),
    }
    b
}

#[test]
fn a_start_survives_a_map_or_an_effect_with_wrong_bytes() {
    let leds = 300;
    lm_player_init(leds);
    let map = map_frame("m-boot", leds);
    let fx = submit("fx-boot", "vec3 shade(Led led) { return vec3(led.pos.x, fract(time), 0.0); }");
    let mut r = Rng(0x2041);
    for n in 0..4000 {
        let kind = n % 5;
        // The map damaged, the effect damaged, then both.
        let bad_map = damaged(&map, &mut r, kind);
        let bad_fx = damaged(&fx, &mut r, kind);
        replay(if n % 3 != 1 { &bad_map } else { &map });
        replay(if n % 3 != 0 { &bad_fx } else { &fx });
        render(leds);
    }
    // The lamp still takes a good map and a good effect.
    assert!(replay(&map) && replay(&fx));
    // One overwritten from some point on is refused, and the reply says so: a flash block
    // of one value, as the board test writes.
    for (good, name) in [(&map, "map"), (&fx, "effect")] {
        for fill in [0x00, 0xFF, b'Z'] {
            for from in [0, 1, good.len() / 4] {
                let mut bad = good.clone();
                bad[from..].fill(fill);
                assert!(!replay(&bad), "a {name} of {fill:#x} from byte {from} was taken");
            }
        }
    }
    assert!(replay(&map) && replay(&fx));
    assert_eq!(unsafe { lm_map_len() }, leds);
    let SMsg::EffectList(l) = handle(&encode(CMsg::ListEffects(pb::ListEffects::default()))) else {
        panic!("effect_list")
    };
    assert!(l.r#effects.iter().any(|e| e.r#deck == 0 && e.r#effect_id.as_str() == "fx-boot"));
}
