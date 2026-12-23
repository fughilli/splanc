//! The beat's effect uniforms (uniform_pool.rs BEAT_ENTRIES, beat_ffi.rs) through the
//! C ABI: an effect declaring `audio_bpm`, `audio_beat_phase`, `audio_beat`,
//! `audio_beat_conf` keeps its UI values (conf 0) with no microphone, then follows the
//! audio contract's `feed_onset` hops; the mesh's side (poll, tx, rx) and a mesh clock
//! step on the way.
//!
//! Own binary: the player and the beat are process-global.

use ledmapper_player_ffi::beat_mesh::{feed_onset, lm_beat_poll, lm_beat_rx, lm_beat_tx, mesh_time_us, status};
use ledmapper_player_ffi::clock_ffi::lm_clock_test_set_mono_us;
use ledmapper_player_ffi::{lm_fx_load, lm_fx_set_active, lm_fx_shade, lm_fx_update, lm_player_init};

const EFFECT: &str = r#"
uniform float audio_bpm : 0.0 .. 300.0 = 60.0;
uniform float audio_beat_phase : 0.0 .. 1.0 = 0.5;
uniform float audio_beat : 0.0 .. 100000.0 = 3.0;
uniform float audio_beat_conf : 0.0 .. 1.0 = 0.5;
vec3 shade(Led led) {
  float w = led.pos.x;
  float v = audio_beat_conf;
  if (w < 2.5) { v = fract(audio_beat / 16.0); }
  if (w < 1.5) { v = audio_beat_phase; }
  if (w < 0.5) { v = audio_bpm / 240.0; }
  return vec3(v, v, v);
}
"#;

fn read(now_us: i64) -> [f32; 4] {
    unsafe { lm_clock_test_set_mono_us(now_us) };
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, 4) });
    let mut o = [0f32; 4];
    for (i, v) in o.iter_mut().enumerate() {
        let mut rgb = [0u8; 3];
        assert!(unsafe { lm_fx_shade(i as u32, i as f32, 0.0, 0.0, rgb.as_mut_ptr()) });
        *v = rgb[0] as f32 / 255.0;
    }
    o
}

fn near(a: f32, b: f32, tol: f32) -> bool {
    (a - b).abs() <= tol
}

/// A clean 120 BPM kick: hops `from..to` (10 ms each, local time), fed as the audio task
/// would, stamped on mesh time; the mesh's tick between hops when `mesh` is on (it drains
/// what the beat sends, as mesh_ffi does). Returns the bodies sent.
fn play(from: i64, to: i64, mesh: Option<i64>) -> usize {
    let mut sent = 0;
    for h in from..to {
        let t = h * 10_000;
        unsafe { lm_clock_test_set_mono_us(t) };
        let kick = h % 50 == 0;
        feed_onset(mesh_time_us(t), if kick { 1.0 } else { 0.02 }, if kick { 1.0 } else { 0.01 }, 0.4);
        if let Some(off) = mesh {
            unsafe { lm_beat_poll(t, off, true, 0x0101) };
            let mut b = [0u8; 128];
            loop {
                let n = unsafe { lm_beat_tx(b.as_mut_ptr(), b.len() as u32) };
                if n == 0 {
                    break;
                }
                assert!(n as usize <= splanc_beat::wire::MAX_BODY);
                sent += 1;
            }
        }
    }
    sent
}

#[test]
fn beat_uniforms_follow_the_microphone_and_ride_through_a_clock_step() {
    lm_player_init(4);
    let fxb = ledmapper_fx_compiler::compile(EFFECT).expect("compiles").fxb;
    assert!(unsafe { lm_fx_load(fxb.as_ptr(), fxb.len()) });
    unsafe { lm_fx_set_active(true) };
    let tol = 1.5 / 255.0;

    // No microphone, no mesh: UI values, conf 0, and no RAM spent on a node.
    let v = read(1_000_000);
    assert!(near(v[0], 60.0 / 240.0, tol) && near(v[1], 0.5, tol) && near(v[2], 3.0 / 16.0, tol), "UI values {v:?}");
    assert!(near(v[3], 0.0, tol), "conf 0 {v:?}");
    assert_eq!(status(), (false, 0));

    // 20 s of a 120 BPM kick, alone.
    play(100, 2_100, None);
    assert!(status().0);
    let t = 21_000_000;
    let v = read(t);
    assert!(near(v[0], 0.5, 2.0 / 255.0), "120 BPM {v:?}");
    assert!(v[3] > 0.5, "confident {v:?}");
    // On the beat: kicks every 500 ms from 0 (phase within ~3 % of a beat of 0).
    let ph = v[1];
    assert!(!(0.03..=0.97).contains(&ph), "phase {ph}");
    // The counter advances by 2 per second.
    let c0 = (read(t)[2] * 16.0).round();
    let c1 = (read(t + 1_000_000)[2] * 16.0).round();
    assert_eq!((c1 - c0).rem_euclid(16.0), 2.0, "counter {c0} -> {c1}");
    // Alone it sends nothing.
    let mut b = [0u8; 128];
    assert_eq!(unsafe { lm_beat_tx(b.as_mut_ptr(), b.len() as u32) }, 0);

    // The mesh comes up: mesh time = local + 7.3 s (a step for the beat clock, which
    // re-anchors: the effect sees no jump in phase).
    let before = read(21_000_000)[1];
    let off = 7_300_000;
    unsafe { lm_beat_poll(21_000_000, off, true, 0x0101) };
    let after = read(21_000_000)[1];
    assert!(near(before, after, 2.0 / 255.0), "no jump {before} -> {after}");
    // ...and runs on, now sending its onsets and model one hop.
    let sent = play(2_100, 2_400, Some(off));
    // One body per 250 ms segment: 12 in 3 s.
    assert!((11..=13).contains(&sent), "bodies sent {sent}");
    let v = read(24_000_000);
    assert!(near(v[0], 0.5, 2.0 / 255.0) && v[3] > 0.5, "still locked {v:?}");
    // A neighbour's body is taken (garbage is ignored, not fatal).
    unsafe { lm_beat_rx(0x0202, [1u8, 2, 3].as_ptr(), 3) };
    unsafe { lm_beat_poll(24_000_000, off, true, 0x0101) };
    assert_eq!(status(), (true, 0), "no ring drops");
}
