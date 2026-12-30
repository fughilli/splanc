//! A crossfade glide the device advances every frame (set_crossfade{duration_ms, curve},
//! "xf_ramp") and start values for a staged effect load (set_uniforms{effect_id},
//! "fx_values_for"), through the C ABI: what a mesh fade and a mesh deploy's timed switch
//! rely on (docs/design/synced-show.md). Own binary: the FFI state is process-global, so
//! one test function walks it in order.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_shade, lm_fx_stage, lm_fx_staged_apply, lm_fx_staged_take, lm_fx_update, lm_fx_values_line, lm_player_handle,
    lm_player_init, lm_sched_apply, lm_sched_len, lm_time_base_put, FEATURES,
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

/// ClientMessage{set_crossfade{position, mode 0, apply_at_ms?, duration_ms, curve}}.
fn glide(position: f64, duration_ms: u32, curve: u32, apply_at: Option<u32>) -> Vec<u8> {
    let mut body = Vec::new();
    varint(&mut body, 1 << 3 | 1);
    body.extend_from_slice(&position.to_le_bytes());
    if let Some(t) = apply_at {
        u_field(&mut body, 4, t.into());
    }
    if duration_ms > 0 {
        u_field(&mut body, 5, duration_ms.into());
    }
    if curve > 0 {
        u_field(&mut body, 6, curve.into());
    }
    len_field(39, &body)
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

fn crossfade(now_ms: i64) -> f64 {
    match raw_at(&encode(CMsg::Hello(pb::Hello::default())), now_ms) {
        Some(SMsg::Welcome(w)) => *w.crossfade().unwrap_or(&0.0),
        other => panic!("expected welcome, got {other:?}"),
    }
}

/// Deck A's output (red channel, LED 0) after one update.
fn shown() -> f32 {
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, 1) });
    let mut rgb = [0u8; 3];
    assert!(unsafe { lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()) });
    rgb[0] as f32 / 255.0
}

fn smoothstep(t: f64) -> f64 {
    t * t * (3.0 - 2.0 * t)
}

#[test]
fn glides_and_start_values_for_a_staged_load() {
    lm_player_init(16);
    assert!(FEATURES.contains(&"xf_ramp") && FEATURES.contains(&"fx_values_for"));
    raw_at(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 10_000, ..Default::default() })), 10_000);

    // -- a scheduled glide: 0 -> 1 over 1 s, eased, from effect time 500 -------------------
    assert!(matches!(raw_at(&glide(1.0, 1000, 1, Some(500)), 10_100), Some(SMsg::Welcome(_))));
    assert_eq!(unsafe { lm_sched_len() }, 1);
    unsafe { lm_sched_apply(10_490) };
    assert_eq!(crossfade(10_490), 0.0, "not before its frame");
    // Every frame (every 10 ms here) on the curve, monotonic, ending exactly at 1.
    let mut last = -1.0;
    for now in (10_500..=11_600).step_by(10) {
        unsafe { lm_sched_apply(now) };
        let x = crossfade(now);
        let want = smoothstep(((now - 10_500) as f64 / 1000.0).clamp(0.0, 1.0));
        assert!((x - want).abs() < 1e-3, "t={now}: {x} vs {want}");
        assert!(x >= last, "monotonic at {now}");
        last = x;
    }
    assert_eq!(crossfade(11_600), 1.0);

    // -- on arrival (no apply_at): from now, linear; a cut ends it where it is ----------
    raw_at(&glide(0.0, 400, 0, None), 12_000);
    unsafe { lm_sched_apply(12_100) };
    assert!((crossfade(12_100) - 0.75).abs() < 1e-3, "{}", crossfade(12_100));
    raw_at(&encode(CMsg::SetCrossfade(pb::SetCrossfade { r#position: 0.6, ..Default::default() })), 12_150);
    for now in [12_200, 12_300, 12_500] {
        unsafe { lm_sched_apply(now) };
        assert!((crossfade(now) - 0.6).abs() < 1e-6, "the cut wins: {}", crossfade(now));
    }
    // Ease out, scheduled: the curve the agent's "ease_out" is.
    raw_at(&glide(0.0, 1000, 3, Some(3_000)), 12_600);
    unsafe { lm_sched_apply(13_000) };
    unsafe { lm_sched_apply(13_500) };
    let want = 0.6 * (1.0 - (1.0 - (1.0 - 0.5f64) * (1.0 - 0.5)));
    assert!((crossfade(13_500) - want).abs() < 1e-3, "{} vs {want}", crossfade(13_500));
    unsafe { lm_sched_apply(14_000) };
    assert_eq!(crossfade(14_000), 0.0);

    // -- start values for a staged load (a mesh share's timed switch) ------------------
    let old = submit("old", "uniform float v : 0.0 .. 1.0 = 0.0;\nvoid update() {}\nvec3 shade(Led led) { return vec3(0.1 + 0.0 * v); }\n");
    assert!(matches!(raw_at(&old, 15_000), Some(SMsg::ResultReady(_))));
    let base = shown();
    assert!((base - 0.1).abs() < 0.01);
    // Values for another effect are dropped (never onto the one showing).
    raw_at(&values_for(0.9, "new", None), 15_010);
    assert!((shown() - base).abs() < 1e-6, "no change for another effect's values");

    let new = submit("new", "uniform float v : 0.0 .. 1.0 = 0.0;\nvoid update() {}\nvec3 shade(Led led) { return vec3(v); }\n");
    let mut replaced: *const u8 = core::ptr::null();
    // The load at effect time 6_000 (device 16_000), and its start values for that time.
    assert_eq!(unsafe { lm_fx_stage(new.as_ptr(), new.len(), 6_000, 15_020, i64::MAX, &mut replaced) }, 1);
    raw_at(&values_for(0.7, "new", Some(6_000)), 15_030);
    assert_eq!(unsafe { lm_sched_len() }, 1);
    let bits = unsafe { lm_sched_apply(15_990) };
    assert_eq!(bits & 8, 0, "not due yet");
    let bits = unsafe { lm_sched_apply(16_000) };
    assert_eq!(bits & 8, 8, "the staged load is due on this frame");
    assert_eq!(unsafe { lm_sched_len() }, 1, "the start values wait for the load");
    let bits = unsafe { lm_fx_staged_apply() };
    assert_eq!(bits & 4, 4, "loaded");
    assert_eq!(unsafe { lm_sched_len() }, 0, "then applied, on the same frame");
    assert!((shown() - 0.7).abs() < 0.01, "the incoming effect starts with its values: {}", shown());
    let (mut f, mut n, mut d) = (core::ptr::null(), 0usize, 0u32);
    assert_eq!(unsafe { lm_fx_staged_take(&mut f, &mut n, &mut d) }, 1);
    assert_eq!((f, n, d), (new.as_ptr(), new.len(), 0));

    // A late member: its load comes after the values' time. They find the outgoing effect
    // and are dropped (no blip on it); the load then shows its own defaults.
    let newer = submit("newer", "uniform float v : 0.0 .. 1.0 = 0.25;\nvoid update() {}\nvec3 shade(Led led) { return vec3(v); }\n");
    raw_at(&values_for(0.9, "newer", Some(7_000)), 16_500);
    unsafe { lm_sched_apply(17_000) };
    assert!((shown() - 0.7).abs() < 0.01, "not onto \"new\"");
    assert!(matches!(raw_at(&newer, 17_100), Some(SMsg::ResultReady(_))));
    assert!((shown() - 0.25).abs() < 0.01);
    // On time again, but no staged load: values for the effect showing apply as usual.
    raw_at(&values_for(0.5, "newer", Some(7_200)), 17_150);
    unsafe { lm_sched_apply(17_200) };
    assert!((shown() - 0.5).abs() < 0.01);
    assert_eq!(values_line(), "[fx] start values for \"newer\" applied deck=0 n=1");
    assert_eq!(values_line(), "", "logged once");

    // The mesh slews the time base 1 ms between the staging and the switch (mesh_effect's
    // cue, one member of three, on CI): the queued values and the staged load move
    // together, so the values still wait for the load and land on the incoming effect.
    let slew = submit("slew", "uniform float v : 0.0 .. 1.0 = 0.0;\nvoid update() {}\nvec3 shade(Led led) { return vec3(v); }\n");
    assert_eq!(unsafe { lm_fx_stage(slew.as_ptr(), slew.len(), 8_000, 17_300, i64::MAX, &mut replaced) }, 1);
    raw_at(&values_for(0.8, "slew", Some(8_000)), 17_310);
    assert_eq!(unsafe { lm_sched_len() }, 1);
    unsafe { lm_time_base_put(9_999, true, -1) }; // epoch 10_000 -> 9_999, same generation
    // One frame covering the switch (frames are 12.5 ms apart on a fixture).
    let bits = unsafe { lm_sched_apply(18_005) };
    assert_eq!(bits & 8, 8, "the staged load is due on this frame");
    assert_eq!(unsafe { lm_sched_len() }, 1, "its start values wait for it");
    unsafe { lm_fx_staged_apply() };
    assert!((shown() - 0.8).abs() < 0.01, "the slewed switch starts with its values: {}", shown());
    assert_eq!(values_line(), "[fx] start values for \"slew\" applied deck=0 n=1");
    assert_eq!(unsafe { lm_fx_staged_take(&mut f, &mut n, &mut d) }, 1);

    // Values whose effect never loads say why they were dropped.
    raw_at(&values_for(0.3, "gone", None), 18_100);
    assert_eq!(values_line(), "[fx] start values for \"gone\" dropped: deck 0 runs \"slew\"");
}

fn values_line() -> String {
    let mut buf = [0u8; 160];
    let n = unsafe { lm_fx_values_line(buf.as_mut_ptr(), buf.len()) };
    String::from_utf8_lossy(&buf[..n]).into_owned()
}
