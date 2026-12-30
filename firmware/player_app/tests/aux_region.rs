//! The FX aux region's one-owner rule through the C ABI (ffi.rs aux_rule / aux_claim): an
//! effect upload staged in one of its two halves, a frame read back from flash (boot replay, a schedule's
//! stored effect), deck B (a crossfade) and a video stream. Every pair, both ways: who may
//! take it from whom, what the loser does (a crossfade cuts onto deck A, a video frame is
//! dropped, a read-back takes a heap block), and that a stuck upload (3 s without a window)
//! never blocks a scheduled effect, a crossfade or video.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_aux_both_free, lm_aux_half, lm_aux_lend, lm_aux_lent, lm_aux_owner, lm_aux_return, lm_aux_rule, lm_aux_stage, lm_aux_unstage,
    lm_fx_clear_deck_b, lm_fx_last_deck, lm_fx_load, lm_fx_set_active, lm_fx_take_cut_note, lm_player_handle,
    lm_player_init, lm_upload_stage, lm_upload_stage_size, lm_upload_touch, lm_upload_unstage,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

const FREE: u32 = 0;
const VIDEO: u32 = 1;
const DECK_B: u32 = 2;
const HALVES: u32 = 3;
// What a half holds (lm_aux_half).
const H_FREE: u32 = 0;
const H_UPLOAD: u32 = 1;
const H_STAGE: u32 = 2;
const H_SAVE: u32 = 3;
const STALE_MS: u32 = 3000;

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 131072>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn handle_at(msg: CMsg, now_ms: i64) -> Option<SMsg> {
    let frame = encode(msg);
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

fn fxb(src: &str) -> Vec<u8> {
    ledmapper_fx_compiler::compile(src).expect("compiles").fxb
}

fn varint(v: &mut Vec<u8>, mut n: usize) {
    while n >= 0x80 {
        v.push((n as u8) | 0x80);
        n >>= 7;
    }
    v.push(n as u8);
}

/// ClientMessage.submit_effect's field number.
const SUBMIT_EFFECT_TAG: usize = 21;

/// A submit_effect onto `deck`, activated: its reply must be result_ready. Hand-encoded, as
/// the generated SubmitEffect.fxb keeps a 64 B cap.
fn submit(deck: u32, now_ms: i64) {
    let b = fxb("void update() {}\nvec3 shade(Led led) { return vec3(0.5, 0.25, 0.0); }\n");
    let mut m = Vec::new();
    m.push(0x0a); // effect_id = 1
    varint(&mut m, 3);
    m.extend_from_slice(b"aux");
    m.push(0x12); // fxb = 2
    varint(&mut m, b.len());
    m.extend_from_slice(&b);
    m.extend_from_slice(&[0x18, 1]); // activate = 3
    m.push(0x20); // deck = 4
    varint(&mut m, deck as usize);
    let mut frame = Vec::new();
    varint(&mut frame, (SUBMIT_EFFECT_TAG << 3) | 2);
    varint(&mut frame, m.len());
    frame.extend_from_slice(&m);
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), now_ms, now_ms, out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "handle returned {n}");
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    match reply.r#msg {
        Some(SMsg::ResultReady(_)) => {}
        other => panic!("expected result_ready, got {other:?}"),
    }
}

/// A 2x2 GRAY8 keyframe (no present_at: shown on arrival, nothing queued).
fn video(now_ms: i64) {
    let _ = handle_at(
        CMsg::SetTexture(pb::SetTexture {
            r#tex_index: 0,
            r#format: 3,
            r#width: 2,
            r#height: 2,
            r#data: micropb::heapless::Vec::from_slice(&[9u8; 4]).unwrap(),
            ..Default::default()
        }),
        now_ms,
    );
}

fn owner() -> u32 {
    unsafe { lm_aux_owner() }
}

/// Deck A plays an effect with a texture (a set_texture reaches the video path).
fn texture_effect() {
    let b = fxb("texture vec3 v(2, 2);\nvoid update() {}\nvec3 shade(Led led) { return sample(v, led.uv); }\n");
    assert!(unsafe { lm_fx_load(b.as_ptr(), b.len()) });
    unsafe { lm_fx_set_active(true) };
}

fn setup() {
    lm_player_init(64);
    texture_effect();
    unsafe {
        lm_fx_clear_deck_b();
        lm_upload_unstage();
        lm_aux_unstage();
        lm_fx_take_cut_note();
    }
}

fn half(i: u32) -> u32 {
    unsafe { lm_aux_half(i) }
}

fn reset() {
    unsafe {
        lm_fx_clear_deck_b();
        lm_upload_unstage();
        lm_aux_unstage();
        lm_aux_return(1);
        lm_aux_return(2);
        lm_fx_take_cut_note();
    }
}

/// The rule's whole table: (owner, requester) for every pair, every pair of halves, stale and
/// not, video idle and not.
#[test]
fn the_rule_for_every_pair() {
    let owners = [FREE, VIDEO, DECK_B, HALVES];
    let hs = [H_FREE, H_UPLOAD, H_STAGE, H_SAVE];
    for &o in &owners {
        for &w in &[VIDEO, DECK_B, HALVES] {
            for &h0 in &hs {
                for &h1 in &hs {
                    for stale in [0, 1] {
                        for idle in [0, 1] {
                            let got = lm_aux_rule(o, w, h0, h1, stale, idle) != 0;
                            let gone = |h: u32| h == H_FREE || (h == H_UPLOAD && stale == 1);
                            let want = match (o, w) {
                                (FREE, _) => true,
                                (VIDEO, VIDEO) | (DECK_B, DECK_B) | (VIDEO, DECK_B) => true,
                                (VIDEO, HALVES) => idle == 1,
                                (HALVES, HALVES) => gone(h0) || gone(h1),
                                (HALVES, DECK_B) | (HALVES, VIDEO) => gone(h0) && gone(h1),
                                _ => false,
                            };
                            assert_eq!(got, want, "owner {o} req {w} halves {h0}/{h1} stale {stale} idle {idle}");
                        }
                    }
                }
            }
        }
    }
}

/// Each half holds the largest frame the transports take.
#[test]
fn a_half_holds_the_largest_frame() {
    assert!(lm_upload_stage_size() >= 4096 + 512);
}

/// Rapid pushes: an upload, its frame lent to the writer, the next upload in the other half,
/// lent too; a third finds both lent (main.cpp then drops a save still queued: its half
/// comes back through lm_aux_return); the writer gives halves back from its own task.
#[test]
fn two_halves_carry_an_upload_and_a_save() {
    setup();
    reset();
    let t = 200_000u32;
    assert!(unsafe { lm_aux_both_free() }, "an idle region: a store save may take a half");
    let a = unsafe { lm_upload_stage(4608, t) };
    assert!(!a.is_null());
    assert_eq!((owner(), half(0), half(1)), (HALVES, H_UPLOAD, H_FREE));
    assert!(!unsafe { lm_aux_both_free() }, "one half busy: the other stays for the next upload");
    assert!(unsafe { lm_upload_stage(4608, t) }.is_null(), "one upload at a time");
    // Its frame is lent to the writer: the half is the writer's, the upload's release is a no-op.
    assert_eq!(unsafe { lm_aux_lend(a.add(16), 4011) }, 1);
    unsafe { lm_upload_unstage() };
    assert_eq!((half(0), half(1)), (H_SAVE, H_FREE));
    assert_eq!(unsafe { lm_aux_lent() }, 0b01);
    // Not in a half / out of it: not lent.
    let x = [0u8; 8];
    assert_eq!(unsafe { lm_aux_lend(x.as_ptr(), 8) }, 0);
    // The next push arrives while the first is saved.
    let b = unsafe { lm_upload_stage(4608, t + 1000) };
    assert!(!b.is_null() && b != a);
    assert_eq!((half(0), half(1)), (H_SAVE, H_UPLOAD));
    assert_eq!(unsafe { lm_aux_lend(b, 4011) }, 2);
    unsafe { lm_upload_unstage() };
    assert_eq!(unsafe { lm_aux_lent() }, 0b11);
    // A third: both lent, no half (main.cpp: a heap block, or drop a queued save).
    assert!(unsafe { lm_upload_stage(4608, t + 2000) }.is_null());
    assert!(unsafe { lm_aux_stage(4011, t + 2000) }.is_null());
    // A crossfade cuts, a video frame is dropped, while the saves run.
    submit(1, i64::from(t + 2000));
    assert_eq!(unsafe { lm_fx_last_deck() }, 0);
    assert_eq!(unsafe { lm_fx_take_cut_note() }, 1);
    video(i64::from(t + 2000));
    assert_eq!(owner(), HALVES);
    // The writer gives half 1 back from its own task.
    std::thread::spawn(|| lm_aux_return(1)).join().unwrap();
    assert_eq!(half(0), H_FREE);
    let c = unsafe { lm_upload_stage(4608, t + 2500) };
    assert_eq!(c, a, "the freed half");
    unsafe { lm_upload_unstage() };
    lm_aux_return(2);
    lm_aux_return(2); // a second return is a no-op
    assert_eq!(owner(), FREE);
    assert!(unsafe { lm_aux_both_free() });
    // A lent half isn't taken by deck B; once given back, deck B gets the region.
    let d = unsafe { lm_upload_stage(4608, t + 3000) };
    assert_eq!(unsafe { lm_aux_lend(d, 100) }, 1);
    unsafe { lm_upload_unstage() };
    submit(1, i64::from(t + 3000 + STALE_MS * 2));
    assert_eq!(unsafe { lm_fx_take_cut_note() }, 1, "a save is never taken, however long");
    lm_aux_return(1);
    submit(1, i64::from(t + 3000 + STALE_MS * 2));
    assert_eq!(owner(), DECK_B);
    reset();
}

#[test]
fn a_live_upload_keeps_its_half_a_stuck_one_gives_way() {
    setup();
    reset();
    let t0 = 10_000u32;
    assert!(!unsafe { lm_upload_stage(4608, t0) }.is_null());
    assert_eq!((owner(), half(0)), (HALVES, H_UPLOAD));
    // A read-back takes the other half; with both busy a second read-back has none.
    assert!(!unsafe { lm_aux_stage(4011, t0 + 100) }.is_null());
    assert_eq!(half(1), H_STAGE);
    unsafe { lm_aux_unstage() };
    assert_eq!(half(1), H_FREE);
    video(i64::from(t0) + 200);
    assert_eq!(owner(), HALVES, "a video frame is dropped");
    // A crossfade: cut onto deck A, said once.
    submit(1, i64::from(t0) + 300);
    assert_eq!(owner(), HALVES);
    assert_eq!(unsafe { lm_fx_last_deck() }, 0, "loaded onto deck A");
    assert_eq!(unsafe { lm_fx_take_cut_note() }, 1);
    assert_eq!(unsafe { lm_fx_take_cut_note() }, 0);
    // Windows keep it live.
    assert_eq!(unsafe { lm_upload_touch(t0 + 2500) }, 1);
    submit(1, i64::from(t0 + 5000));
    assert_eq!(unsafe { lm_fx_take_cut_note() }, 1, "2.5 s since its last window: live");
    // Stuck: a crossfade takes the region (no cut); the upload's next window learns it lost it.
    submit(1, i64::from(t0 + 2500 + STALE_MS));
    assert_eq!(owner(), DECK_B);
    assert_eq!(unsafe { lm_fx_last_deck() }, 1);
    assert_eq!(unsafe { lm_fx_take_cut_note() }, 0);
    assert_eq!(unsafe { lm_upload_touch(t0 + 2600 + STALE_MS) }, 0);
    unsafe { lm_upload_unstage() };
    assert_eq!(owner(), DECK_B, "the loser's release gives nothing back");
    unsafe { lm_fx_clear_deck_b() };
    assert_eq!(owner(), FREE);
    // Stuck with the other half busy: a read-back takes the stuck upload's half.
    assert!(!unsafe { lm_upload_stage(4608, t0 + 20_000) }.is_null());
    let p = unsafe { lm_aux_stage(4011, t0 + 20_000) };
    assert_eq!(unsafe { lm_aux_lend(p, 4011) }, 2); // the other half lent to the writer
    unsafe { lm_aux_unstage() };
    assert!(unsafe { lm_aux_stage(4011, t0 + 20_100) }.is_null(), "live upload + save: no half");
    assert!(!unsafe { lm_aux_stage(4011, t0 + 20_000 + STALE_MS) }.is_null());
    assert_eq!((half(0), half(1)), (H_STAGE, H_SAVE));
    assert_eq!(unsafe { lm_upload_touch(t0 + 20_000 + STALE_MS + 10) }, 0);
    unsafe { lm_upload_unstage() };
    assert_eq!(half(0), H_STAGE);
    unsafe { lm_aux_unstage() };
    lm_aux_return(2);
    assert_eq!(owner(), FREE);
    // Stuck again, alone: a video frame takes the region.
    texture_effect();
    assert!(!unsafe { lm_upload_stage(4608, t0 + 40_000) }.is_null());
    video(i64::from(t0 + 40_000 + STALE_MS));
    assert_eq!(owner(), VIDEO);
    assert_eq!(unsafe { lm_upload_touch(t0 + 40_000 + STALE_MS + 10) }, 0);
    unsafe { lm_upload_unstage() };
    assert_eq!(owner(), VIDEO);
    reset();
}

/// A read-back in dispatch holds its half: a crossfade cuts and video is dropped; an upload
/// takes the other half; released, free.
#[test]
fn a_read_back_holds_its_half_for_its_dispatch() {
    setup();
    reset();
    let t = 50_000u32;
    assert!(!unsafe { lm_aux_stage(4011, t) }.is_null());
    assert!(!unsafe { lm_upload_stage(4608, t) }.is_null(), "the other half");
    unsafe { lm_upload_unstage() };
    video(i64::from(t));
    assert_eq!(owner(), HALVES);
    submit(1, i64::from(t));
    assert_eq!(unsafe { lm_fx_last_deck() }, 0);
    assert_eq!(unsafe { lm_fx_take_cut_note() }, 1);
    unsafe { lm_aux_unstage() };
    assert_eq!(owner(), FREE);
}

/// Deck B holds it: nothing takes it (an upload or a read-back takes a heap block, video is
/// dropped); unloading deck B gives it back.
#[test]
fn deck_b_holds_it_until_unloaded() {
    setup();
    reset();
    let t = 80_000u32;
    submit(1, i64::from(t));
    assert_eq!(owner(), DECK_B);
    assert!(unsafe { lm_upload_stage(4608, t) }.is_null());
    assert!(unsafe { lm_aux_stage(4011, t + STALE_MS * 2) }.is_null());
    video(i64::from(t));
    assert_eq!(owner(), DECK_B);
    unsafe { lm_fx_clear_deck_b() };
    assert_eq!(owner(), FREE);
}

/// An idle video stream gives way to an upload, a read-back and deck B; video takes a free
/// region back on its next frame.
#[test]
fn an_idle_video_stream_gives_way() {
    setup();
    reset();
    let t = 120_000u32;
    video(i64::from(t));
    assert_eq!(owner(), VIDEO);
    assert!(!unsafe { lm_upload_stage(4608, t) }.is_null());
    assert_eq!(owner(), HALVES);
    unsafe { lm_upload_unstage() };
    video(i64::from(t));
    assert_eq!(owner(), VIDEO);
    assert!(!unsafe { lm_aux_stage(4011, t) }.is_null());
    unsafe { lm_aux_unstage() };
    video(i64::from(t));
    submit(1, i64::from(t));
    assert_eq!(owner(), DECK_B);
    assert_eq!(unsafe { lm_fx_take_cut_note() }, 0);
    unsafe { lm_fx_clear_deck_b() };
}
