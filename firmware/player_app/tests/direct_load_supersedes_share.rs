//! A newer direct load onto a deck supersedes a mesh share still waiting for that deck's
//! switch time (a9eada's forced shot, 1.19.6 and main alike): share A staged, then C loaded
//! directly and answered result_ready; A switched in 0.6 s later and was saved over C. Now
//! the waiting share is handed back unloaded (outcome 3). A share that comes after a direct
//! load still wins at its time; a share for the other deck, a direct load that fails, and a
//! direct held load are left as they were. Own binary: the FFI state is process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_shade, lm_fx_stage, lm_fx_staged_apply, lm_fx_staged_take, lm_fx_update, lm_player_handle, lm_player_init,
    lm_sched_apply,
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

fn u_field(out: &mut Vec<u8>, field: u32, v: u64) {
    varint(out, (field as u64) << 3);
    varint(out, v);
}


/// ClientMessage{submit_effect{effect_id, fxb, activate, deck}}.
fn submit_deck(effect_id: &str, src: &str, deck: u32) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, effect_id.as_bytes());
    body.extend(len_field(2, &fxb));
    u_field(&mut body, 3, 1);
    if deck != 0 {
        u_field(&mut body, 4, deck.into());
    }
    len_field(21, &body)
}

fn submit(effect_id: &str, src: &str) -> Vec<u8> {
    submit_deck(effect_id, src, 0)
}

fn shade(v: &str) -> String {
    format!("void update() {{}}\nvec3 shade(Led led) {{ return vec3({v}); }}\n")
}

/// Deck A's output (red channel, LED 0) after one update.
fn shown() -> f32 {
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, 1) });
    let mut rgb = [0u8; 3];
    assert!(unsafe { lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()) });
    rgb[0] as f32 / 255.0
}

fn stage(frame: &[u8], apply_at: u32, now: i64) {
    let mut replaced: *const u8 = core::ptr::null();
    assert_eq!(unsafe { lm_fx_stage(frame.as_ptr(), frame.len(), apply_at, now, &mut replaced) }, 1, "staged");
}

/// lm_fx_staged_take outcome 3 (ffi.rs STAGED_SUPERSEDED).
///
/// The render task's frame at `now`: the staged load if due. Returns lm_fx_staged_apply's
/// bits (0: nothing due).
fn frame(now: i64) -> u32 {
    if unsafe { lm_sched_apply(now) } & 8 == 0 {
        return 0;
    }
    unsafe { lm_fx_staged_apply() }
}

/// loopTask taking the staged outcome: (outcome, frame, deck).
fn take() -> (u32, *const u8, u32) {
    let (mut f, mut n, mut d) = (core::ptr::null(), 0usize, 0u32);
    let r = unsafe { lm_fx_staged_take(&mut f, &mut n, &mut d) };
    (r, f, d)
}

fn ready(m: Option<SMsg>) -> bool {
    matches!(m, Some(SMsg::ResultReady(_)))
}

#[test]
fn a_newer_direct_load_wins_over_an_older_waiting_share_and_not_the_reverse() {
    lm_player_init(16);
    raw_at(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 10_000, ..Default::default() })), 10_000);
    assert!(ready(raw_at(&submit("old", &shade("0.1")), 10_100)));

    // -- the forced shot: share A waits for 6_000 (device 16_000); C loads directly at 15_400
    let a = submit("a", &shade("0.3"));
    stage(&a, 6_000, 15_000);
    assert!(ready(raw_at(&submit("c", &shade("0.6")), 15_400)), "C answered");
    assert!((shown() - 0.6).abs() < 0.01);
    // Past A's time C still shows: A was never loaded over it (main: it was, and saved).
    let mut loaded = 0;
    for now in [15_410, 16_000, 16_600] {
        loaded |= frame(now) & 4;
    }
    assert!((shown() - 0.6).abs() < 0.01, "C stays, not A: {}", shown());
    assert_eq!(loaded, 0, "A not loaded");
    // Handed back unloaded (3: superseded), so loopTask doesn't persist it.
    assert_eq!(take(), (3, a.as_ptr(), 0), "superseded: not persisted");

    // -- the reverse: C2 loaded directly first, then share B (newer) waits: B wins at its time
    assert!(ready(raw_at(&submit("c2", &shade("0.2")), 20_000)));
    let b = submit("b", &shade("0.8"));
    stage(&b, 11_000, 20_100);
    assert_eq!(frame(20_500), 0, "not before its time");
    assert!((shown() - 0.2).abs() < 0.01);
    assert_eq!(frame(21_000) & 4, 4, "B loads at its time");
    assert_eq!(take(), (1, b.as_ptr(), 0));
    assert!((shown() - 0.8).abs() < 0.01);

    // -- a direct load onto the other deck leaves a deck-A share waiting
    let d = submit("d", &shade("0.4"));
    stage(&d, 13_000, 22_000);
    assert!(ready(raw_at(&submit_deck("e", &shade("0.9"), 1), 22_100)));
    assert_eq!(frame(22_200), 0, "still waiting");
    assert_eq!(frame(23_000) & 4, 4, "loads at its time");
    assert_eq!(take(), (1, d.as_ptr(), 0));

    // -- a direct load that fails (a bad fxb) leaves the share waiting
    let g = submit("g", &shade("0.5"));
    stage(&g, 15_000, 24_000);
    let mut body = len_field(1, b"bad");
    body.extend(len_field(2, &[1, 2, 3]));
    u_field(&mut body, 3, 1);
    assert!(!ready(raw_at(&len_field(21, &body), 24_100)), "refused");
    assert_eq!(frame(24_200), 0, "still waiting");
    assert_eq!(frame(25_000) & 4, 4, "loads at its time");
    assert_eq!(take(), (1, g.as_ptr(), 0));
    assert!((shown() - 0.5).abs() < 0.01);
}
