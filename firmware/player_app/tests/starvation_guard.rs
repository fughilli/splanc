//! Expensive effects cannot starve the runtime: the guards the player's C ABI
//! gives main.cpp's render task (render_once) for a user effect, driven exactly
//! as the render loop drives them — lm_fx_update once per frame, lm_fx_shade per
//! LED, then lm_perf_push with the frame's cycle spans.
//!
//! * abort: every update()/shade() runs under a per-invocation instruction
//!   budget, so each runaway call hands control back after a bounded amount of
//!   work (the LED is held black, the frame completes); a non-default budget is
//!   enforced the same way. The budget is per CALL, not per frame: a runaway
//!   effect can still cost up to (LEDs + 1) x budget opcodes every frame, a known
//!   PR-28 gap these tests do not count as covered. (lm_fx_set_budget and the
//!   wall-time deadline flag are hooks no firmware path calls yet; the deadline
//!   case below is an untraced mechanism test.)
//! * notify: a cancelled update() is reported (lm_fx_last_update_outcome feeds
//!   the render loop's `[fx] update=budget` log) and frames main.cpp flags as
//!   over the frame budget (1 / the autoscaler's target FPS) are counted into the PerfReport the app polls /
//!   is pushed (the over-budget decision itself is main.cpp's, not tested here);
//! * recover: the app can switch a runaway effect off over the protocol.
//!
//! The FFI state is process-global (one player, as on the device), so every
//! test re-initializes it and the target runs with `--test-threads=1`.

use ledmapper_fx_vm::DEFAULT_BUDGET;
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_active, lm_fx_clear, lm_fx_last_update_outcome, lm_fx_set_budget, lm_fx_set_deadline,
    lm_fx_shade, lm_fx_update, lm_perf_build_report, lm_perf_instr_shade, lm_perf_push,
    lm_player_handle, lm_player_init,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

/// The frame budget a fresh device reports: the framerate autoscaler (FUG-82)
/// starts every effect at 30 fps and the budget tracks its live target
/// (cpu_hz / current_fps; render_once flags overruns against lm_fps_budget_cycles).
const FRAME_BUDGET_CYCLES: u32 = 160_000_000 / 30;
/// LEDs per rendered frame in these tests.
const LEDS: u32 = 64;
/// One 30 fps frame.
const DT: f32 = 1.0 / 30.0;

/// A shade() that never finishes on its own (a user script with a runaway loop).
const RUNAWAY_SHADE: &str = "vec3 shade(Led led) {\n\
     float x = 0.0;\n\
     for (int i = 0; i < 2000000000; i = i + 1) { x = x + 1.0; }\n\
     return vec3(fract(x), 0.0, 0.0);\n}\n";
/// A runaway update() in front of a trivially cheap, solid-red shade().
const RUNAWAY_UPDATE: &str = "state float spin;\n\
     void update() { for (int i = 0; i < 2000000000; i = i + 1) { spin = spin + 1.0; } }\n\
     vec3 shade(Led led) { return vec3(1.0, 0.0, 0.0); }\n";
/// Well-behaved effect: a few hundred loop iterations per LED (a few thousand
/// opcodes) — comfortably inside the default budget, well above a tiny one.
const BOUNDED_LOOP: &str = "vec3 shade(Led led) {\n\
     float x = 0.0;\n\
     for (int i = 0; i < 300; i = i + 1) { x = x + 0.001; }\n\
     return vec3(x, 0.0, 1.0);\n}\n";
/// Well-behaved but long-running (~2000 iterations): long enough that the VM
/// polls the wall-time deadline flag while it runs.
const LONG_LOOP: &str = "vec3 shade(Led led) {\n\
     float x = 0.0;\n\
     for (int i = 0; i < 2000; i = i + 1) { x = x + 0.0001; }\n\
     return vec3(x, 1.0, 0.0);\n}\n";
const SOLID_GREEN: &str = "vec3 shade(Led led) { return vec3(0.0, 1.0, 0.0); }\n";

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 4096>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn handle(frame: &[u8]) -> Option<SMsg> {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 0, 0, out.as_mut_ptr(), out.len()) };
    assert!(n >= 0, "lm_player_handle returned {n}");
    if n == 0 {
        return None;
    }
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    reply.r#msg
}

fn varint(mut v: u64, out: &mut Vec<u8>) {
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

fn len_field(field: u32, bytes: &[u8], out: &mut Vec<u8>) {
    varint(u64::from(field << 3 | 2), out);
    varint(bytes.len() as u64, out);
    out.extend_from_slice(bytes);
}

/// `ClientMessage{submit_effect{effect_id, fxb, activate}}` as the app puts it on
/// the wire (the generated bindings cap `fxb` far below a real effect, which is
/// why the player hand-walks this arm too).
fn submit_effect_frame(id: &str, fxb: &[u8], activate: bool) -> Vec<u8> {
    let mut body = Vec::new();
    len_field(1, id.as_bytes(), &mut body);
    len_field(2, fxb, &mut body);
    if activate {
        varint(3 << 3, &mut body);
        varint(1, &mut body);
    }
    let mut frame = Vec::new();
    len_field(21, &body, &mut frame);
    frame
}

/// `ClientMessage{set_effect{effect_id}}`.
fn set_effect_frame(id: &str) -> Vec<u8> {
    let mut body = Vec::new();
    len_field(1, id.as_bytes(), &mut body);
    let mut frame = Vec::new();
    len_field(22, &body, &mut frame);
    frame
}

/// Compile `src` and submit it (activated) through the protocol, as the app does.
fn submit_active(id: &str, src: &str) {
    let fxb = ledmapper_fx_compiler::compile(src)
        .unwrap_or_else(|d| panic!("effect compiles: {d:?}"))
        .fxb;
    match handle(&submit_effect_frame(id, &fxb, true)) {
        Some(SMsg::ResultReady(r)) => assert_eq!(r.r#map_id.as_str(), id),
        other => panic!("submit_effect must be accepted, got {other:?}"),
    }
    assert!(unsafe { lm_fx_active() }, "the submitted effect drives the render loop");
}

/// The same onto deck B, beside the effect on deck A.
fn submit_deck_b(id: &str, src: &str) {
    let fxb = ledmapper_fx_compiler::compile(src).expect("effect compiles").fxb;
    let mut body = Vec::new();
    len_field(1, id.as_bytes(), &mut body);
    len_field(2, &fxb, &mut body);
    body.extend([3 << 3, 1, 4 << 3, 1]); // activate, deck 1
    let mut frame = Vec::new();
    len_field(21, &body, &mut frame);
    assert!(matches!(handle(&frame), Some(SMsg::ResultReady(_))), "{id} loads on deck B");
}

fn set_perf(mode: pb::SetPerf_::Mode) -> pb::PerfReport {
    let sp = pb::SetPerf { r#mode: mode, r#interval_ms: 0 };
    match handle(&encode(CMsg::SetPerf(sp))) {
        Some(SMsg::PerfReport(r)) => r,
        other => panic!("set_perf replies with a perf_report, got {other:?}"),
    }
}

fn perf_report() -> pb::PerfReport {
    match handle(&encode(CMsg::GetPerfReport(pb::GetPerfReport::default()))) {
        Some(SMsg::PerfReport(r)) => r,
        other => panic!("get_perf_report replies with a perf_report, got {other:?}"),
    }
}

/// A fresh device: player re-initialized, no effect, default budget, perf off.
fn fresh_device() {
    lm_player_init(LEDS);
    unsafe {
        lm_fx_clear();
        lm_fx_set_budget(0);
    }
    lm_fx_set_deadline(false);
    set_perf(pb::SetPerf_::Mode::Off);
}

/// Shade one LED the way render_once does; Some(rgb) when it rendered, None
/// when the bounded-execution guard cancelled it (the render loop paints black).
fn shade(i: u32) -> Option<[u8; 3]> {
    const SENTINEL: [u8; 3] = [7, 7, 7];
    let mut rgb = SENTINEL;
    if unsafe { lm_fx_shade(i, i as f32 * 0.01, 0.0, 0.0, rgb.as_mut_ptr()) } {
        Some(rgb)
    } else {
        assert_eq!(rgb, SENTINEL, "a cancelled shade must not write a colour");
        None
    }
}

/// One full effect frame: update() then shade() over every LED; returns how many
/// LED shades the guard cancelled.
fn render_frame(frame: u32) -> u32 {
    assert!(unsafe { lm_fx_update(frame as f32 * DT, DT, frame, LEDS) }, "an active effect renders");
    (0..LEDS).filter(|&i| shade(i).is_none()).count() as u32
}

#[test]
fn each_runaway_shade_call_is_cut_off_within_the_per_invocation_instruction_budget() {
    // Partial PR-28 evidence: the per-invocation abort only. Nothing here treats
    // the frame's total (up to LEDs x budget) as a safe bound.
    rr::verifies!("PR-28");
    fresh_device();
    // FULL perf so the shade opcode count is latched.
    set_perf(pb::SetPerf_::Mode::Full);
    submit_active("runaway-shade", RUNAWAY_SHADE);
    for frame in 0..2 {
        assert!(unsafe { lm_fx_update(frame as f32 * DT, DT, frame, LEDS) }, "an active effect renders");
        for i in 0..LEDS {
            let before = unsafe { lm_perf_instr_shade() };
            assert_eq!(shade(i), None, "frame {frame} LED {i}: the runaway shade is cancelled, not run out");
            let spent = unsafe { lm_perf_instr_shade() } - before;
            assert!(
                spent > 0 && spent <= DEFAULT_BUDGET,
                "frame {frame} LED {i}: one shade() call ran {spent} opcodes (budget {DEFAULT_BUDGET})"
            );
        }
    }
}

/// During a crossfade the other effect still colours an LED whose shade() was cancelled, so
/// nothing tells the render loop about it. On the C6 and C3 it needs no telling: it looks at
/// the time before every LED (long_frame.h Hold). What counts there is that one LED is
/// bounded: one budget per effect.
#[test]
fn a_runaway_shade_in_either_effect_of_a_crossfade_stays_bounded_per_led() {
    rr::verifies!("PR-28");
    for (a, b, runaways) in [
        (RUNAWAY_SHADE, SOLID_GREEN, 1),
        (SOLID_GREEN, RUNAWAY_SHADE, 1),
        (RUNAWAY_SHADE, RUNAWAY_SHADE, 2),
    ] {
        fresh_device();
        set_perf(pb::SetPerf_::Mode::Full);
        submit_active("a", a);
        submit_deck_b("b", b);
        for (frame, pos) in [0.1, 0.5, 0.9].into_iter().enumerate() {
            handle(&encode(CMsg::SetCrossfade(pb::SetCrossfade { r#position: pos, ..Default::default() })));
            let frame = frame as u32;
            assert!(unsafe { lm_fx_update(frame as f32 * DT, DT, frame, LEDS) });
            for i in 0..LEDS {
                let before = unsafe { lm_perf_instr_shade() };
                let c = shade(i);
                let spent = unsafe { lm_perf_instr_shade() } - before;
                assert_eq!(c.is_none(), runaways == 2, "position {pos} LED {i}: the other effect's colour");
                assert!(
                    spent > (runaways - 1) * DEFAULT_BUDGET && spent <= runaways * DEFAULT_BUDGET + 1000,
                    "position {pos} LED {i}: {spent} opcodes with {runaways} runaway effects"
                );
            }
        }
        // fresh_device() empties deck A only, and keeps the crossfade position.
        handle(&encode(CMsg::SetCrossfade(pb::SetCrossfade::default())));
        let mut body = Vec::new();
        len_field(1, b"off", &mut body);
        body.extend([2 << 3, 1]); // deck 1
        let mut off = Vec::new();
        len_field(22, &body, &mut off);
        handle(&off); // stops the effect on deck B
        handle(&off); // and unloads it
        unsafe { lm_fx_clear() };
        assert!(!unsafe { lm_fx_update(0.0, DT, 0, LEDS) }, "both decks are empty");
    }
}

#[test]
fn a_runaway_update_is_cut_off_and_reported_while_the_frame_still_renders() {
    rr::verifies!("PR-28");
    fresh_device();
    submit_active("runaway-update", RUNAWAY_UPDATE);
    assert_eq!(render_frame(0), 0, "the per-LED shades still render after a cancelled update()");
    // 1 = budget exceeded: what the render loop logs as `[fx] ... update=budget`.
    assert_eq!(unsafe { lm_fx_last_update_outcome() }, 1);
    assert_eq!(shade(3), Some([255, 0, 0]));
    // Replacing it with a well-behaved effect clears the report.
    submit_active("solid", SOLID_GREEN);
    assert_eq!(render_frame(1), 0);
    assert_eq!(unsafe { lm_fx_last_update_outcome() }, 0, "a completed update() reports ok");
}

#[test]
fn a_non_default_instruction_budget_is_enforced_per_invocation() {
    // Partial PR-28 evidence: the same per-call abort at another budget. (No
    // firmware path calls lm_fx_set_budget today: there is no autoscaling.)
    rr::verifies!("PR-28");
    fresh_device();
    submit_active("bounded", BOUNDED_LOOP);
    assert_eq!(render_frame(0), 0, "a few thousand opcodes per LED fit the default budget");
    let lit = shade(0).expect("renders under the default budget");
    assert_eq!(lit[2], 255);
    // Tighten the ceiling below the effect's per-LED cost: every shade is cut off.
    unsafe { lm_fx_set_budget(500) };
    assert_eq!(render_frame(1), LEDS, "a tightened budget cancels the now over-budget shades");
    // 0 restores the default ceiling and the effect renders again.
    unsafe { lm_fx_set_budget(0) };
    assert_eq!(render_frame(2), 0);
    assert_eq!(shade(0), Some(lit));
}

/// Untraced mechanism test: the VM honours the deadline flag, but no firmware
/// code raises it yet (main.cpp leaves arming the wall-time timer as a TODO(hw)),
/// so it is not evidence that the device aborts frames at a deadline.
#[test]
fn a_raised_frame_deadline_cancels_long_shades_until_the_next_frame_starts() {
    fresh_device();
    submit_active("long", LONG_LOOP);
    assert_eq!(render_frame(0), 0, "within budget and before the deadline: renders");
    let before = shade(1).expect("renders before the deadline");
    // The frame deadline passes mid-sweep: the remaining long shades unwind.
    lm_fx_set_deadline(true);
    assert_eq!(shade(1), None, "a shade running past the frame deadline is cancelled");
    assert_eq!(shade(2), None);
    // The next frame's update() starts with a fresh deadline.
    assert_eq!(render_frame(1), 0);
    assert_eq!(shade(1), Some(before));
}

#[test]
fn frames_over_the_frame_budget_are_counted_once_and_reported_to_the_app() {
    rr::verifies!("PR-28");
    fresh_device();
    set_perf(pb::SetPerf_::Mode::Basic);
    // Five rendered effect frames as render_once pushes them; two overran the
    // frame budget (frame+show cycles above it). The overran flag is passed in:
    // the threshold decision is main.cpp's and untested here.
    let over = FRAME_BUDGET_CYCLES + 1;
    let under = FRAME_BUDGET_CYCLES / 2;
    unsafe {
        lm_perf_push(0, 1_000, 2_000, under, 1_000, LEDS, false);
        lm_perf_push(1, 1_000, over, over, 1_000, LEDS, true);
        lm_perf_push(2, 1_000, 2_000, under, 1_000, LEDS, false);
        lm_perf_push(3, 1_000, over, over, 1_000, LEDS, true);
        lm_perf_push(4, 1_000, 2_000, under, 1_000, LEDS, false);
    }
    let r = perf_report();
    assert_eq!(r.r#budget_cycles, FRAME_BUDGET_CYCLES, "the report carries the headroom target");
    assert_eq!(r.r#overruns, 2, "every over-budget frame is reported");
    assert_eq!(r.r#frame_cycles_max, over);
    // Since-drain counters: the next poll does not re-report the same overruns.
    assert_eq!(perf_report().r#overruns, 0);
    // The unsolicited push (main.cpp emit_perf_report_if_due) notifies too.
    unsafe { lm_perf_push(5, 1_000, over, over, 1_000, LEDS, true) };
    let mut buf = vec![0u8; 2048];
    let n = unsafe { lm_perf_build_report(buf.as_mut_ptr(), buf.len()) };
    assert!(n > 0, "a perf mode is active, so a report is pushed ({n})");
    let mut pushed = pb::ServerMessage::default();
    pushed.decode_from_bytes(&buf[..n as usize]).expect("pushed report decodes");
    match pushed.r#msg {
        Some(SMsg::PerfReport(p)) => assert_eq!(p.r#overruns, 1),
        other => panic!("pushed frame is a perf_report, got {other:?}"),
    }
}

#[test]
fn the_app_can_switch_a_runaway_effect_off() {
    rr::verifies!("PR-28");
    fresh_device();
    submit_active("runaway-shade", RUNAWAY_SHADE);
    assert_eq!(render_frame(0), LEDS);
    // The session keeps answering between frames and the user can stop the
    // unsafe workload: set_effect("off") clears it, so the render loop falls back
    // to the built-in playback / idle path.
    match handle(&encode(CMsg::Hello(pb::Hello::default()))) {
        Some(SMsg::Welcome(_)) => {}
        other => panic!("hello still answers, got {other:?}"),
    }
    match handle(&set_effect_frame("off")) {
        Some(SMsg::PlaybackState(_)) => {}
        other => panic!("set_effect replies playback_state, got {other:?}"),
    }
    assert!(!unsafe { lm_fx_active() }, "the runaway effect no longer drives the render loop");
    assert!(!unsafe { lm_fx_update(0.0, DT, 1, LEDS) }, "nothing left to run");
}
