//! The beat's RAM on a fixture with no microphone (beat_ffi.rs "No RAM until there is a beat
//! to use"): none for packets alone or for an effect alone, one block for both, none when the
//! heap can't spare it (the effect runs on), and back when the effect or the mesh ends.
//!
//! Own binary: the player and the beat are process-global.

use std::sync::atomic::Ordering;

use ledmapper_player_ffi::beat_mesh::{lm_beat_poll, lm_beat_rx, status};
use ledmapper_player_ffi::heap_spare::TEST_ROOM;
use ledmapper_player_ffi::clock_ffi::lm_clock_test_set_mono_us;
use ledmapper_player_ffi::{lm_fx_load, lm_fx_set_active, lm_fx_shade, lm_fx_update, lm_player_init};

const EFFECT: &str = r#"
uniform float audio_beat_conf : 0.0 .. 1.0 = 0.5;
vec3 shade(Led led) { return vec3(audio_beat_conf, 0.5, 0.0); }
"#;

/// 1 s: a frame every 10 ms if `effect` runs, a packet every 250 ms if `packets` come, the
/// mesh's tick every 10 ms.
fn second(t: &mut i64, effect: bool, packets: bool) {
    for i in 0..100 {
        *t += 10_000;
        unsafe {
            lm_clock_test_set_mono_us(*t);
            if effect {
                assert!(lm_fx_update(0.0, 0.01, 0, 4));
                let mut rgb = [0u8; 3];
                assert!(lm_fx_shade(0, 0.0, 0.0, 0.0, rgb.as_mut_ptr()));
                assert_eq!(rgb[0], 0, "no beat: conf 0");
                assert!(rgb[1] > 100, "the effect runs");
            }
            if packets && i % 25 == 0 {
                lm_beat_rx(0x0202, [1u8, 2, 3].as_ptr(), 3);
            }
            lm_beat_poll(*t, 5_000_000, true, 0x0101);
        }
    }
}

#[test]
fn a_fixture_without_a_microphone_pays_only_while_it_uses_the_beat() {
    lm_player_init(4);
    let fxb = ledmapper_fx_compiler::compile(EFFECT).expect("compiles").fxb;
    assert!(unsafe { lm_fx_load(fxb.as_ptr(), fxb.len()) });
    unsafe { lm_fx_set_active(true) };
    let mut t = 1_000_000;
    let have = || status().0;

    second(&mut t, false, true);
    assert!(!have(), "neighbours' beats, no effect that reads them");
    second(&mut t, true, false);
    assert!(!have(), "an effect, no beat on the air");

    // No room: the effect runs on, and the heap is asked again only after a while.
    TEST_ROOM.store(false, Ordering::Relaxed);
    second(&mut t, true, true);
    assert!(!have());
    TEST_ROOM.store(true, Ordering::Relaxed);
    second(&mut t, true, true);
    assert!(!have(), "not asked on every packet");
    for _ in 0..5 {
        second(&mut t, true, true);
    }
    assert!(have(), "asked again");

    // Another effect: freed a few seconds later, though packets still come.
    second(&mut t, false, true);
    assert!(have());
    for _ in 0..6 {
        second(&mut t, false, true);
    }
    assert!(!have());

    // Mesh time lost for a while: kept. The mesh ended: freed at once.
    second(&mut t, true, true);
    assert!(have());
    unsafe { lm_beat_poll(t, 0, false, 0x0101) };
    assert!(have());
    unsafe { lm_beat_poll(t, 0, false, 0) };
    assert!(!have());

    // The mesh stays off (paused for a phone over Bluetooth, or not started yet) while the
    // effect still reads the beat: no block, so the mesh finds the room it needs. Once it
    // ticks again, the beat comes back with a neighbour's packet.
    for _ in 0..200 {
        t += 10_000;
        unsafe {
            lm_clock_test_set_mono_us(t);
            assert!(lm_fx_update(0.0, 0.01, 0, 4));
        }
        assert!(!have(), "no mesh, no block");
    }
    unsafe { lm_beat_poll(t, 5_000_000, true, 0x0101) };
    assert!(!have(), "the mesh is back, no packet yet");
    second(&mut t, true, true);
    assert!(have());
}
