//! The crossfade hold (D-692), through the C ABI the render loop drives: a scheduled
//! glide between two loaded decks drops the rate the frame BEFORE its first two-deck
//! frame, to what the decks' measured compute fits, holds it steady while both shade,
//! and restores it when one deck is left. No two-deck frame is paced at the one-deck
//! rate (what made mesh_effect's late frames). Own binary: the FFI state is
//! process-global, so one test function walks it in order.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fps_current_fps, lm_fps_held, lm_fps_on_frame, lm_fx_shade, lm_fx_update, lm_fx_xf_frame, lm_player_handle,
    lm_player_init, lm_sched_apply,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 131072>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn raw_at(frame: &[u8], now_ms: i64) -> Option<SMsg> {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), now_ms, now_ms, out.as_mut_ptr(), out.len()) };
    assert!(n >= 0, "handle returned {n}");
    if n == 0 {
        return None;
    }
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    reply.r#msg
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

/// ClientMessage{submit_effect{effect_id, fxb, activate, deck}}.
fn submit(effect_id: &str, deck: u32, src: &str) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, effect_id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]);
    if deck > 0 {
        body.extend([4 << 3, deck as u8]);
    }
    len_field(21, &body)
}

fn glide(position: f64, duration_ms: u32, apply_at: Option<u32>) -> Vec<u8> {
    let mut m = pb::SetCrossfade { r#position: position, ..Default::default() };
    if let Some(at) = apply_at {
        m.set_apply_at_ms(at);
    }
    m.set_duration_ms(duration_ms);
    encode(CMsg::SetCrossfade(m))
}

const ONE_DECK_US: u32 = 9_000;
const TWO_DECK_US: u32 = 18_000;

/// One render-loop frame at device ms `now`, as main.cpp runs it: the frame's compute
/// is one deck's or both decks' (what lm_fx_update says shades). Returns (the rung the
/// frame was paced at, the interval to the next frame start in µs, both decks shaded).
fn frame(now: i64) -> (u32, u32, bool) {
    let paced = unsafe { lm_fps_current_fps() };
    unsafe { lm_sched_apply(now) };
    assert!(unsafe { lm_fx_update(now as f32 / 1000.0, 0.0125, 0, 1) });
    let mut rgb = [0u8; 3];
    unsafe { lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()) };
    let x = match raw_at(&encode(CMsg::Hello(pb::Hello::default())), now) {
        Some(SMsg::Welcome(w)) => *w.crossfade().unwrap_or(&0.0),
        other => panic!("expected welcome, got {other:?}"),
    };
    let both = x > 0.0 && x < 1.0;
    let cpu = if both { TWO_DECK_US } else { ONE_DECK_US };
    let fps = unsafe { lm_fps_current_fps() };
    unsafe { lm_fx_xf_frame(cpu, if fps > 0 { 2000 / fps } else { 0 }) };
    let delay_ms = unsafe { lm_fps_on_frame(cpu + 300, cpu, 0, 1) };
    (paced, cpu + 300 + delay_ms * 1000, both)
}

#[test]
fn the_rate_drops_before_a_glide_and_no_two_deck_frame_is_late() {
    lm_player_init(1);
    raw_at(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 10_000, ..Default::default() })), 10_000);
    let a = submit("calm", 0, "void update() {}\nvec3 shade(Led led) { return vec3(0.2); }\n");
    let b = submit("storm", 1, "void update() {}\nvec3 shade(Led led) { return vec3(0.8); }\n");
    assert!(matches!(raw_at(&a, 10_000), Some(SMsg::ResultReady(_))));
    assert!(matches!(raw_at(&b, 10_000), Some(SMsg::ResultReady(_))));

    // Deck A alone, long enough for the autoscaler to climb to 80 and to measure it.
    let mut now = 10_000i64;
    let next = |now: &mut i64| {
        let r = frame(*now);
        *now += (r.1 as i64 + 500) / 1000;
        r
    };
    for _ in 0..600 {
        next(&mut now);
    }
    assert_eq!(unsafe { lm_fps_current_fps() }, 80);
    assert!(!unsafe { lm_fps_held() });

    // A glide to deck B over 2 s, half a second ahead on the time base.
    let start = now + 500;
    raw_at(&glide(1.0, 2_000, Some((start - 10_000) as u32)), now);
    let mut held_before = false;
    let mut two_deck = 0;
    let mut glide_rungs = Vec::new();
    while now < start + 2_500 {
        let at = now;
        let (paced, interval_us, both) = next(&mut now);
        // Held after a frame that started before the glide: its sleep already paces for two.
        if at < start && unsafe { lm_fps_held() } {
            held_before = true;
        }
        if both {
            two_deck += 1;
            glide_rungs.push(paced);
            // Paced for two decks: the frame fits its rung's period, so it is not late.
            let period = 1_000_000 / paced;
            assert!(TWO_DECK_US * 100 <= period * 80, "a two-deck frame paced at {paced} fps");
            assert!(interval_us <= period * 3 / 2, "late: {interval_us} us at {paced} fps");
        }
    }
    assert!(held_before, "the hold starts before the glide's first frame");
    assert!(two_deck > 20, "{two_deck}");
    // 18 ms of compute at 80% duty: 22.5 ms -> 40 fps, steady through the glide.
    assert!(glide_rungs.iter().all(|&r| r == 40), "{glide_rungs:?}");
    // Deck B left alone: its cost is the pair's measured compute less deck A's (9 ms),
    // so the rate comes back to 80 at once, not through a window's search.
    assert!(!unsafe { lm_fps_held() });
    assert_eq!(unsafe { lm_fps_current_fps() }, 80);

    // Settled on deck B at 80. A glide back ON ARRIVAL (one lamp, no time base): it
    // starts a frame on, so the hold paces its first two-deck frame too.
    for _ in 0..100 {
        next(&mut now);
    }
    raw_at(&glide(0.0, 1_000, None), now);
    let mut two_deck = 0;
    let end = now + 1_500;
    while now < end {
        let (paced, interval_us, both) = next(&mut now);
        if both {
            two_deck += 1;
            assert_eq!(paced, 40, "a two-deck frame paced at {paced} fps");
            assert!(interval_us <= 37_500, "late: {interval_us} us");
        }
    }
    assert!(two_deck > 10, "{two_deck}");
    assert!(!unsafe { lm_fps_held() });
    assert_eq!(unsafe { lm_fps_current_fps() }, 80);
}
