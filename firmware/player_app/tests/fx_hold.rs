//! A direct upload held to load on a given frame (submit_effect{hold}, then a set_effect
//! naming it; feature "fx_hold", D-680), through the C ABI: what a deploy to several
//! standalone players relies on to land on deck A on one frame (docs/design/synced-show.md
//! "Deploys"). Own binary: the FFI state is process-global, so one test walks it in order.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_direct_expire, lm_fx_direct_pending, lm_fx_direct_take, lm_fx_hold, lm_fx_is_hold, lm_fx_shade, lm_fx_stage,
    lm_fx_stage_cancel, lm_fx_staged_apply, lm_fx_staged_take, lm_fx_update, lm_player_handle, lm_player_init,
    lm_player_replay, lm_sched_apply, lm_sched_len,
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


/// ClientMessage{set_uniforms{values: [{slot 0, [v]}], commit false, apply_at_ms?, effect_id?}}.
fn values_for(v: f32, effect_id: &str, apply_at: Option<u32>) -> Vec<u8> {
    let mut uv = vec![1 << 3, 0];
    uv.extend(len_field(2, &v.to_le_bytes()));
    let mut body = len_field(1, &uv);
    body.extend([2 << 3, 0]);
    if let Some(t) = apply_at {
        u_field(&mut body, 5, t.into());
    }
    if !effect_id.is_empty() {
        body.extend(len_field(6, effect_id.as_bytes()));
    }
    len_field(23, &body)
}

/// ClientMessage{submit_effect{effect_id, fxb, activate, deck 0}}.
fn submit(effect_id: &str, src: &str) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, effect_id.as_bytes());
    body.extend(len_field(2, &fxb));
    u_field(&mut body, 3, 1);
    len_field(21, &body)
}


/// Deck A's output (red channel, LED 0) after one update.
fn shown() -> f32 {
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, 1) });
    let mut rgb = [0u8; 3];
    assert!(unsafe { lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()) });
    rgb[0] as f32 / 255.0
}

/// ClientMessage{submit_effect{effect_id, fxb, activate, deck 0, hold}}.
fn held(effect_id: &str, src: &str) -> Vec<u8> {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, effect_id.as_bytes());
    body.extend(len_field(2, &fxb));
    u_field(&mut body, 3, 1);
    u_field(&mut body, 8, 1);
    len_field(21, &body)
}

/// ClientMessage{set_effect{effect_id, deck, apply_at_ms?}}.
fn set_effect(effect_id: &str, deck: u32, apply_at: Option<u32>) -> Vec<u8> {
    let mut body = len_field(1, effect_id.as_bytes());
    if deck > 0 {
        u_field(&mut body, 2, deck.into());
    }
    if let Some(t) = apply_at {
        u_field(&mut body, 3, t.into());
    }
    len_field(22, &body)
}

/// lm_fx_hold: (reply, kept, replaced).
fn hold(frame: &[u8], now_ms: i64) -> (Option<SMsg>, bool, *const u8) {
    let mut out = vec![0u8; 4096];
    let (mut kept, mut replaced) = (0u32, core::ptr::null());
    let n = unsafe {
        lm_fx_hold(
            if frame.is_empty() { core::ptr::null() } else { frame.as_ptr() },
            frame.len(),
            now_ms,
            out.as_mut_ptr(),
            out.len(),
            &mut kept,
            &mut replaced,
        )
    };
    assert!(n > 0, "hold replied {n}");
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    (reply.r#msg, kept == 1, replaced)
}

fn error_code(m: Option<SMsg>) -> String {
    match m {
        Some(SMsg::Error(e)) => e.r#code.as_str().to_string(),
        other => panic!("expected an error, got {other:?}"),
    }
}

fn shade(v: &str) -> String {
    format!("uniform float v : 0.0 .. 1.0 = {v};\nvoid update() {{}}\nvec3 shade(Led led) {{ return vec3(v); }}\n")
}

#[test]
fn a_held_upload_loads_on_its_set_effects_frame() {
    lm_player_init(16);
    raw_at(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 10_000, ..Default::default() })), 10_000);
    let old = submit("old", &shade("0.1"));
    assert!(matches!(raw_at(&old, 10_100), Some(SMsg::ResultReady(_))));
    assert!((shown() - 0.1).abs() < 0.01);

    // -- held: checked, kept, nothing changes -----------------------------------------
    let new = held("new", &shade("0.3"));
    assert_eq!(unsafe { lm_fx_is_hold(new.as_ptr(), new.len()) }, 1);
    assert_eq!(unsafe { lm_fx_is_hold(old.as_ptr(), old.len()) }, 0);
    let (r, kept, replaced) = hold(&new, 15_000);
    match r {
        Some(SMsg::ResultReady(rr)) => assert_eq!(rr.r#map_id.as_str(), "new"),
        other => panic!("expected result_ready, got {other:?}"),
    }
    assert!(kept && replaced.is_null());
    assert_eq!(unsafe { lm_fx_direct_pending() }, new.as_ptr());
    for now in [15_010, 15_500, 20_000] {
        assert_eq!(unsafe { lm_sched_apply(now) } & 8, 0, "held: never due on its own");
    }
    assert!((shown() - 0.1).abs() < 0.01, "the running effect keeps playing");
    // A hold that reaches the plain dispatch (a transport that doesn't take holds) is
    // refused, never loaded on arrival.
    assert_eq!(error_code(raw_at(&held("x", &shade("0.9")), 15_020)), "busy");
    assert!((shown() - 0.1).abs() < 0.01);
    // A set_effect for another effect or deck isn't its start.
    raw_at(&set_effect("new", 1, Some(9_000)), 15_030);
    assert_eq!(unsafe { lm_sched_len() }, 1, "the deck-B set_effect is an ordinary scheduled one");
    unsafe { lm_sched_apply(19_000) };
    assert_eq!(unsafe { lm_fx_direct_pending() }, new.as_ptr(), "still held");

    // -- the start: its set_effect at effect time 11_000 (device 21_000), start values too
    raw_at(&values_for(0.6, "new", Some(11_000)), 20_100);
    assert!(matches!(raw_at(&set_effect("new", 0, Some(11_000)), 20_110), Some(SMsg::PlaybackState(_))));
    assert_eq!(unsafe { lm_sched_apply(20_990) } & 8, 0, "not before its frame");
    assert!((shown() - 0.1).abs() < 0.01);
    assert_eq!(unsafe { lm_sched_apply(21_000) } & 8, 8, "due on its frame");
    assert_eq!(unsafe { lm_sched_len() }, 1, "the start values wait for the load");
    assert_eq!(unsafe { lm_fx_staged_apply() } & 4, 4, "loaded");
    assert_eq!(unsafe { lm_sched_len() }, 0);
    assert!((shown() - 0.6).abs() < 0.01, "deck A shows it with its start values: {}", shown());
    assert!(unsafe { lm_fx_direct_pending() }.is_null());
    // The outcome is the transport's (persist + free), not the mesh's.
    let (mut f, mut n, mut d) = (core::ptr::null(), 0usize, 0u32);
    assert_eq!(unsafe { lm_fx_staged_take(&mut f, &mut n, &mut d) }, 0);
    assert_eq!(unsafe { lm_fx_direct_take(&mut f, &mut n, &mut d) }, 1);
    assert_eq!((f, n, d), (new.as_ptr(), new.len(), 1), "deck A, activated: persist it");

    // -- a second hold replaces the first; one nobody starts is dropped ----------------
    let a = held("a", &shade("0.2"));
    let b = held("b", &shade("0.4"));
    assert!(hold(&a, 30_000).1);
    let (_, kept, replaced) = hold(&b, 30_100);
    assert!(kept && replaced == a.as_ptr(), "the earlier copy comes back to be freed");
    assert!(unsafe { lm_fx_direct_expire(50_000, 30_000) }.is_null(), "not yet");
    assert_eq!(unsafe { lm_fx_direct_expire(60_200, 30_000) }, b.as_ptr());
    assert!(unsafe { lm_fx_direct_pending() }.is_null());
    assert!((shown() - 0.6).abs() < 0.01, "nothing changed");

    // -- no copy (no heap): refused ------------------------------------------------------
    let (r, kept, _) = hold(&[], 60_300);
    assert!(!kept);
    assert_eq!(error_code(r), "no_memory");
    // A bad effect: refused as its load would be.
    let mut body = len_field(1, b"bad");
    body.extend(len_field(2, b"not an fxb"));
    u_field(&mut body, 3, 1);
    u_field(&mut body, 8, 1);
    let (r, kept, _) = hold(&len_field(21, &body), 60_400);
    assert!(!kept);
    assert!(matches!(r, Some(SMsg::Error(_))));

    // -- the mesh's staged load and a held one don't mix --------------------------------
    let c = held("c", &shade("0.5"));
    assert!(hold(&c, 61_000).1);
    let share = submit("share", &shade("0.7"));
    let mut rep: *const u8 = core::ptr::null();
    assert_eq!(unsafe { lm_fx_stage(share.as_ptr(), share.len(), 60_000, 61_010, i64::MAX, &mut rep) }, -1, "the held one stays");
    assert!(unsafe { lm_fx_stage_cancel() }.is_null(), "the mesh turning off leaves it");
    assert_eq!(unsafe { lm_fx_direct_pending() }, c.as_ptr());
    // Started without a time: loaded before the reply (what follows it lands on it).
    assert!(matches!(raw_at(&set_effect("c", 0, None), 61_100), Some(SMsg::PlaybackState(_))));
    assert!(unsafe { lm_fx_direct_pending() }.is_null());
    assert_eq!(unsafe { lm_sched_apply(61_100) } & 8, 0, "nothing left for the render task");
    assert!((shown() - 0.5).abs() < 0.01);
    assert_eq!(unsafe { lm_fx_direct_take(&mut f, &mut n, &mut d) }, 1);
    // Now the mesh stages one: a hold waits its turn ("busy"), the mesh's frame untouched.
    assert_eq!(unsafe { lm_fx_stage(share.as_ptr(), share.len(), 60_000, 61_200, i64::MAX, &mut rep) }, 1);
    let (r, kept, _) = hold(&held("d", &shade("0.9")), 61_210);
    assert!(!kept);
    assert_eq!(error_code(r), "busy");
    assert_eq!(unsafe { lm_fx_stage_cancel() }, share.as_ptr());

    // -- the boot replays what loopTask persisted: the held frame, hold and all ----------
    // (rig-2 agent_deploy_sync: a reset after a held deck-A load came back dark, because
    // fs_replay put the stored submit_effect{hold} through the plain path, which refuses
    // a hold.) Received, it is still refused; replayed from flash, it loads.
    let boot = held("boot", &shade("0.6"));
    assert_eq!(error_code(raw_at(&boot, 62_000)), "busy");
    assert!((shown() - 0.5).abs() < 0.01, "a refused hold changes nothing");
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_replay(boot.as_ptr(), boot.len(), 62_100, out.as_mut_ptr(), out.len()) };
    assert!(n > 0);
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    assert!(matches!(reply.r#msg, Some(SMsg::ResultReady(_))), "{:?}", reply.r#msg);
    assert!((shown() - 0.6).abs() < 0.01, "the persisted held load runs after a boot");
    assert!(unsafe { lm_fx_direct_pending() }.is_null(), "and isn't held again");
    assert_eq!(error_code(raw_at(&held("e", &shade("0.2")), 62_200)), "busy", "replay mode doesn't stick");
}
