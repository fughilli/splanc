//! A shared effect load (mesh M6, a staged submit_effect) starts at its apply instant on
//! every lamp, through the C ABI. HITL mesh_sync_fight (rig-4, 2026-12-22) found the first
//! share onto idle lamps starting integrating effects up to 56 ms apart: an idle lamp's
//! render task polls every 100 ms, so the load landed on its next poll, and update()'s
//! first dt was that late frame's period. Now (1) the idle sleep is capped just past the
//! next scheduled change (lm_sched_wake_ms) and (2) the load's first dt counts from its
//! due time, so `time - acc` after the first update is the apply instant on every lamp.
//! Own binary: the FFI state is process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_clock, lm_fx_stage, lm_fx_staged_apply, lm_fx_staged_take, lm_player_handle, lm_player_init,
    lm_sched_apply, lm_sched_wake_ms, sched_wake_ms, staged_first_prev, SCHED_WAKE_AFTER_MS,
};
use micropb::{MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 131072>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn handle(frame: &[u8], now_ms: i64) {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), now_ms, now_ms, out.as_mut_ptr(), out.len()) };
    assert!(n >= 0, "handle returned {n}");
}

fn len_field(field: u32, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut v = ((field as u64) << 3) | 2;
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            break;
        }
        out.push(b | 0x80);
    }
    let mut n = body.len() as u64;
    loop {
        let b = (n & 0x7f) as u8;
        n >>= 7;
        if n == 0 {
            out.push(b);
            break;
        }
        out.push(b | 0x80);
    }
    out.extend_from_slice(body);
    out
}

/// ClientMessage{submit_effect{effect_id, fxb, activate}}: an integrator.
fn submit(effect_id: &str) -> Vec<u8> {
    let src = "shared state float acc;\nvoid update() { acc = acc + dt; }\nvec3 shade(Led led) { return vec3(fract(acc)); }\n";
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, effect_id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]); // activate
    len_field(21, &body)
}

/// One render frame at device `now` (the previous one `wall` ms before): the staged load
/// if it is due, then the frame's (time, dt).
fn frame(now: i64, wall: u32) -> (bool, f32, f32) {
    let bits = unsafe { lm_sched_apply(now) };
    let loaded = bits & 8 != 0 && unsafe { lm_fx_staged_apply() } & 4 != 0;
    let (mut t, mut dt) = (0f32, 0f32);
    assert!(unsafe { lm_fx_clock(now, wall, &mut t, &mut dt) }, "on the time base");
    (loaded, t, dt)
}

fn take() {
    let (mut f, mut n, mut d) = (core::ptr::null(), 0usize, 0u32);
    assert_eq!(unsafe { lm_fx_staged_take(&mut f, &mut n, &mut d) }, 1);
}

#[test]
fn pure_helpers() {
    // Off the time base: no anchor. On it: the due time's `now - epoch`.
    assert_eq!(staged_first_prev(16_000, None), None);
    assert_eq!(staged_first_prev(16_000, Some(10_000)), Some(6_000));
    assert_eq!(staged_first_prev(9_000, Some(10_000)), Some(0));
    // The idle poll (100 ms) is cut to just past the next change...
    assert_eq!(sched_wake_ms(Some(16_000), 15_950, 100), 50 + SCHED_WAKE_AFTER_MS as u32);
    // ...not lengthened past the poll, not changed with nothing scheduled...
    assert_eq!(sched_wake_ms(Some(16_200), 15_950, 100), 100);
    assert_eq!(sched_wake_ms(None, 15_950, 100), 100);
    // ...and a change already past its wake is never spun on (lm_sched_apply holds it).
    assert_eq!(sched_wake_ms(Some(15_900), 15_950, 100), 100);
    assert_eq!(sched_wake_ms(Some(15_948), 15_950, 100), 2);
}

#[test]
fn a_late_idle_frame_and_an_on_time_frame_start_the_effect_at_the_same_instant() {
    lm_player_init(16);
    handle(&encode(CMsg::SetTimeBase(pb::SetTimeBase { r#epoch_ms: 10_000, ..Default::default() })), 10_000);
    let mut replaced: *const u8 = core::ptr::null();

    // Lamp A, idle: its last pass was at 15_900; the load is due at effect time 6_000.
    frame(15_900, 100);
    let a = submit("a");
    assert_eq!(unsafe { lm_fx_stage(a.as_ptr(), a.len(), 6_000, 15_900, i64::MAX, &mut replaced) }, 1);
    // (1) Its next idle sleep ends just past the due time, not at the 100 ms poll.
    assert_eq!(unsafe { lm_sched_wake_ms(15_900, 100) }, 100, "104 ms away: the poll is shorter");
    assert_eq!(unsafe { lm_sched_wake_ms(15_950, 100) }, 54);
    // (2) Even a pass that comes 56 ms late (the old poll) starts the effect at 6.000 s:
    // dt is the time since the due instant, not the 156 ms since the last pass.
    let (loaded, t, dt) = frame(16_056, 156);
    assert!(loaded);
    assert!((t - 6.056).abs() < 1e-4 && (dt - 0.056).abs() < 1e-4, "t {t} dt {dt}");
    let late_start = t - dt;
    take();

    // Lamp B (the same player, a second share), on time: due at 8_000, loaded at 18_004.
    frame(17_990, 12);
    let b = submit("b");
    assert_eq!(unsafe { lm_fx_stage(b.as_ptr(), b.len(), 8_000, 17_990, i64::MAX, &mut replaced) }, 1);
    let (loaded, t, dt) = frame(18_004, 14);
    assert!(loaded);
    assert!((dt - 0.004).abs() < 1e-4, "dt {dt}");
    // Both start their integrators at their apply instant: `time - acc` after the first
    // update is the due time, however late the frame.
    assert!((late_start - 6.0).abs() < 1e-4 && (t - dt - 8.0).abs() < 1e-4, "{late_start} {}", t - dt);
    take();
    // Afterwards dt is the frame period again.
    let (_, _, dt) = frame(18_017, 13);
    assert!((dt - 0.013).abs() < 1e-4);
    // Nothing scheduled: the idle poll is left alone.
    assert_eq!(unsafe { lm_sched_wake_ms(18_017, 100) }, 100);
}
