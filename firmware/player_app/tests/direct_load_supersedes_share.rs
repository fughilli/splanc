//! #1939: the later user choice wins over a mesh share, by when each reached this lamp
//! (a9eada's forced shot, 1.19.6 and main alike: share A accepted, C loaded directly and
//! answered result_ready, then A switched in over C and was saved). A share accepted before
//! the user's choice for its deck never loads over it, whether the choice came during the
//! fetch (lm_fx_stage refuses it) or while it waited (handed back unloaded at its time). A
//! share accepted after the choice wins; automatic loads (the timed queue applying an order
//! sent earlier, a mesh dispatch) are no choice; a failed load or another deck isn't either.
//! Own binary: the FFI state is process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::lm_clock_test_set_mono_us;
use ledmapper_player_ffi::{
    lm_fx_loads_not_user, lm_fx_shade, lm_fx_stage, lm_fx_staged_apply, lm_fx_staged_take, lm_fx_update,
    lm_fx_user_chose_since, lm_player_handle, lm_player_init, lm_sched_apply, STAGE_SUPERSEDED, STAGED_SUPERSEDED,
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

/// The device clock (ms) for both millis and esp_timer (the fake monotonic clock).
fn at(now_ms: i64) {
    unsafe { lm_clock_test_set_mono_us(now_ms * 1000) };
}

/// A share accepted here at `since_ms` staged now at `now`: lm_fx_stage's answer.
fn stage(frame: &[u8], apply_at: u32, now: i64, since_ms: i64) -> i32 {
    at(now);
    let mut replaced: *const u8 = core::ptr::null();
    unsafe { lm_fx_stage(frame.as_ptr(), frame.len(), apply_at, now, since_ms * 1000, &mut replaced) }
}

/// A frame from the app at `now` (handled now: the moment the order arrived here).
fn app(frame: &[u8], now: i64) -> Option<SMsg> {
    at(now);
    raw_at(frame, now)
}

/// lm_fx_staged_take outcome 3 (ffi.rs STAGED_SUPERSEDED).
///
/// The render task's frame at `now`: the staged load if due. Returns lm_fx_staged_apply's
/// bits (0: nothing due).
fn frame(now: i64) -> u32 {
    at(now);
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
fn the_later_user_choice_wins_over_a_share_at_every_stage() {
    lm_player_init(16);
    at(10_000);
    raw_at(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 10_000, ..Default::default() })), 10_000);
    assert!(ready(app(&submit("old", &shade("0.1")), 10_100)));

    // -- during the fetch: share A accepted at 15_000, C loaded directly at 15_400, the fetch
    // ends and A would stage at 16_000 for 16_250: not staged, C stays.
    let a = submit("a", &shade("0.3"));
    assert!(ready(app(&submit("c", &shade("0.6")), 15_400)));
    assert!(unsafe { lm_fx_user_chose_since(0, 15_000_000) });
    assert_eq!(stage(&a, 6_250, 16_000, 15_000), STAGE_SUPERSEDED, "older than the user's choice");
    for now in [16_250, 16_600] {
        assert_eq!(frame(now), 0, "nothing to switch in");
    }
    assert!((shown() - 0.6).abs() < 0.01, "C stays, not A: {}", shown());

    // -- during the wait: share B accepted at 20_000, staged at 20_100 for 21_000; C2 loaded
    // directly at 20_500: B is handed back unloaded at its time (3), C2 stays.
    let b = submit("b", &shade("0.3"));
    assert_eq!(stage(&b, 11_000, 20_100, 20_000), 1);
    assert!(ready(app(&submit("c2", &shade("0.7")), 20_500)));
    let mut loaded = 0;
    for now in [20_600, 21_000, 21_600] {
        loaded |= frame(now) & 4;
    }
    assert_eq!(loaded, 0, "B not loaded");
    assert!((shown() - 0.7).abs() < 0.01, "C2 stays, not B: {}", shown());
    assert_eq!(take(), (STAGED_SUPERSEDED, b.as_ptr(), 0), "superseded: not persisted");

    // -- the reverse: C3 loaded at 22_000, share D accepted at 22_100 (a moment later): D wins
    // at its time.
    assert!(ready(app(&submit("c3", &shade("0.2")), 22_000)));
    let d = submit("d", &shade("0.8"));
    assert_eq!(stage(&d, 13_000, 22_200, 22_100), 1);
    assert_eq!(frame(23_000) & 4, 4, "D loads at its time");
    assert_eq!(take(), (1, d.as_ptr(), 0));
    assert!((shown() - 0.8).abs() < 0.01);

    // -- an order sent BEFORE the share whose time falls in the share's wait: a timed
    // set_effect for deck A sent at 24_000 for 25_500, share E accepted at 24_500 for 26_000.
    // The timed order counts when it arrived (before E): E still wins at 26_000.
    let mut body = len_field(1, b"d");
    u_field(&mut body, 3, 15_500);
    app(&len_field(22, &body), 24_000);
    let e = submit("e", &shade("0.9"));
    assert_eq!(stage(&e, 16_000, 24_600, 24_500), 1);
    frame(25_500);
    assert_eq!(frame(26_000) & 4, 4, "E loads at its time");
    assert_eq!(take(), (1, e.as_ptr(), 0));
    assert!((shown() - 0.9).abs() < 0.01, "E, not the earlier timed order: {}", shown());

    // -- the mesh's own dispatch (a share or catch-up loaded now) is no user choice
    let f = submit("f", &shade("0.5"));
    assert_eq!(stage(&f, 18_000, 27_000, 26_900), 1);
    unsafe { lm_fx_loads_not_user(true) };
    assert!(ready(app(&submit("meshnow", &shade("0.25")), 27_200)));
    unsafe { lm_fx_loads_not_user(false) };
    assert_eq!(frame(28_000) & 4, 4, "F loads at its time");
    assert_eq!(take(), (1, f.as_ptr(), 0));

    // -- a direct load onto the other deck, or one that fails, leaves a deck-A share
    let g = submit("g", &shade("0.45"));
    assert_eq!(stage(&g, 20_000, 29_000, 28_900), 1);
    assert!(ready(app(&submit_deck("other", &shade("0.9"), 1), 29_100)));
    let mut bad = len_field(1, b"bad");
    bad.extend(len_field(2, &[1, 2, 3]));
    u_field(&mut bad, 3, 1);
    assert!(!ready(app(&len_field(21, &bad), 29_200)), "refused");
    assert_eq!(frame(30_000) & 4, 4, "G loads at its time");
    assert_eq!(take(), (1, g.as_ptr(), 0));
    assert!((shown() - 0.45).abs() < 0.01);
}
