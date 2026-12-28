//! The microphone through the C ABI (audio_ffi.rs, docs/design/audio.md): an effect
//! declaring the `audio_*` uniforms keeps its UI values with no mic, then sees the
//! newest hop's features once the capture side feeds slots and the loop task drains;
//! each hop reaches the beat tracker's feed on mesh time; get_audio returns the
//! state and the frames after `since_seq`.
//!
//! Own binary: the player and the audio block are process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::audio_ffi::{
    lm_audio_begin, lm_audio_block_align, lm_audio_block_size, lm_audio_drain, lm_audio_feed, lm_audio_overflow,
    lm_audio_end, lm_audio_present, lm_audio_wanted, lm_mesh_time_offset, AUDIO_LIVE, BEAT_FEED_LOG, FRAME_BYTES,
};
use ledmapper_player_ffi::beat_mesh::status as beat_status;
use ledmapper_player_ffi::clock_ffi::lm_clock_test_set_mono_us;
use ledmapper_player_ffi::{lm_fx_load, lm_fx_set_active, lm_fx_shade, lm_fx_update, lm_player_handle, lm_player_init};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;
use std::sync::atomic::Ordering;

const EFFECT: &str = r#"
uniform float audio_level : 0.0 .. 1.0 = 0.25;
uniform float audio_peak : 0.0 .. 1.0 = 0.25;
uniform float audio_onset : 0.0 .. 1.0 = 0.25;
uniform vec4 audio_bands_lo = 0.25, 0.25, 0.25, 0.25;
uniform mat4 audio_bands;
vec3 shade(Led led) {
  float w = led.pos.x;
  float v = audio_bands[1][3];
  if (w < 4.5) { v = audio_bands[0][0]; }
  if (w < 3.5) { v = audio_bands_lo.x; }
  if (w < 2.5) { v = audio_onset; }
  if (w < 1.5) { v = audio_peak; }
  if (w < 0.5) { v = audio_level; }
  return vec3(v, v, v);
}
"#;

fn read() -> [f32; 6] {
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, 6) });
    let mut o = [0f32; 6];
    for (i, v) in o.iter_mut().enumerate() {
        let mut rgb = [0u8; 3];
        assert!(unsafe { lm_fx_shade(i as u32, i as f32, 0.0, 0.0, rgb.as_mut_ptr()) });
        *v = rgb[0] as f32 / 255.0;
    }
    o
}

fn get_audio(since: u32, now_us: i64) -> pb::AudioState {
    unsafe { lm_clock_test_set_mono_us(now_us) };
    let env = pb::ClientMessage { r#msg: Some(CMsg::GetAudio(pb::GetAudio { since_seq: since })) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 64>::new());
    env.encode(&mut enc).unwrap();
    let frame = enc.into_writer().to_vec();
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 0, 0, out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "{n}");
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("decodes");
    match reply.r#msg {
        Some(SMsg::AudioState(s)) => s,
        other => panic!("audio_state expected, got {other:?}"),
    }
}

/// `secs` of a 120 BPM kick over a 440 Hz tone at 32 kHz, fed as 5 ms DMA buffers read on
/// time from local µs `t0`, draining every 20 ms (after a mesh-time report 5 s ahead when
/// `mesh`, as the mesh's loop-task tick would). Returns the local µs at the end.
fn feed(secs: f64, t0: i64, mesh: bool) -> i64 {
    let n = (secs * 32_000.0) as usize;
    let mut t = t0;
    for k in 0..n / 160 {
        let slots: Vec<i32> = (0..160)
            .map(|j| {
                let i = k * 160 + j;
                let ts = i as f64 / 32_000.0;
                let tb = ts % 0.5;
                let x = 0.1 * (2.0 * std::f64::consts::PI * 440.0 * ts).sin()
                    + 0.5 * (2.0 * std::f64::consts::PI * 60.0 * tb).sin() * (-tb / 0.04).exp();
                ((x * 8_388_607.0) as i32) << 8
            })
            .collect();
        t = t0 + ((k as i64 + 1) * 160 * 1_000_000) / 32_000;
        unsafe { lm_audio_feed(slots.as_ptr(), slots.len(), t + 30) };
        if k % 4 == 3 {
            if mesh {
                // The mesh tick reports its offset to both (mesh_ffi.rs ns_mesh_tick); the
                // beat feed is stamped on the beat's view of it.
                unsafe { lm_mesh_time_offset(5_000_000, 2, t + 100) };
                unsafe { ledmapper_player_ffi::beat_ffi::lm_beat_poll(t + 100, 5_000_000, true, 0x0101) };
            }
            unsafe { lm_audio_drain(t + 200) };
        }
    }
    t
}

#[test]
fn audio_uniforms_beat_feed_and_get_audio() {
    lm_player_init(16);
    let fxb = ledmapper_fx_compiler::compile(EFFECT).expect("compiles").fxb;
    assert!(unsafe { lm_fx_load(fxb.as_ptr(), fxb.len()) });
    unsafe { lm_fx_set_active(true) };
    let tol = 1.5 / 255.0;

    // No mic: UI values, and get_audio says unsupported.
    let v = read();
    assert!(v[..4].iter().all(|&x| (x - 0.25).abs() < tol), "{v:?}");
    let s = get_audio(0, 1_000);
    assert!(!s.supported);
    unsafe { lm_audio_drain(1_000) }; // no block: a no-op
    assert!(!AUDIO_LIVE.load(Ordering::Relaxed));

    // The capture side's block: a bad rate or a misaligned block is refused.
    // The whole mic state, on mic boards only (docs/design/audio.md §budget).
    println!("audio block: {} B", lm_audio_block_size());
    assert!(lm_audio_block_size() < 8 * 1024, "{}", lm_audio_block_size());
    let words = lm_audio_block_size().div_ceil(8) + 1;
    let mut mem = vec![0u64; words];
    assert!(lm_audio_block_align() <= 8);
    let p = mem.as_mut_ptr() as *mut u8;
    unsafe {
        assert!(!lm_audio_begin(p, words * 8, 44_100, 0, std::ptr::null(), None));
        assert!(!lm_audio_begin(p.add(1), words * 8 - 1, 32_000, 0, std::ptr::null(), None));
        assert!(lm_audio_begin(p, words * 8, 32_000, 0, c"T5848".as_ptr(), None));
        assert!(!lm_audio_begin(p, words * 8, 32_000, 0, std::ptr::null(), None), "only once");
    }

    // A synced mesh 5 s ahead of local time.
    let t0 = 10_000_000i64;
    let t = feed(3.0, t0, true);
    unsafe { lm_audio_drain(t + 300) };
    assert!(AUDIO_LIVE.load(Ordering::Relaxed));

    // The pool writes the newest hop.
    let s = get_audio(0, t + 400);
    assert!(s.supported && s.running, "{s:?}");
    let v = read();
    assert!((v[0] - s.level).abs() < tol, "level {v:?} vs {}", s.level);
    assert!((v[1] - s.peak).abs() < tol, "peak {v:?}");
    assert!((v[2] - s.onset).abs() < tol, "onset {v:?}");
    assert!((v[3] - s.bands[0]).abs() < tol && (v[4] - s.bands[0]).abs() < tol, "band 0 {v:?} {:?}", s.bands);
    assert!((v[5] - s.bands[7]).abs() < tol, "band 7 via mat4 [1][3] {v:?} {:?}", s.bands);

    // get_audio: the state and the newest 64 frames.
    assert_eq!(s.mic.as_str(), "T5848");
    assert_eq!((s.sample_rate_hz, s.capture_rate_hz, s.hop_us), (16_000, 32_000, 10_000));
    assert_eq!(s.frame_bytes as usize, FRAME_BYTES);
    assert_eq!(s.frame_count, 64);
    assert_eq!(s.frames.len(), 64 * FRAME_BYTES);
    assert_eq!(s.bands.len(), 8);
    assert_eq!(s.band_edges_hz.len(), 9);
    assert!(s.hops >= 280 && s.seq == s.hops, "{} {}", s.hops, s.seq);
    assert!(s.mesh_time);
    let last = &s.frames[63 * FRAME_BYTES..];
    assert_eq!(last[0], (s.level * 255.0).round() as u8);
    // The 440 Hz tone dominates band 3 (333-625 Hz) between kicks.
    let top = s.band_dbfs.iter().enumerate().fold((0, f32::MIN), |a, (i, &v)| if v > a.1 { (i, v) } else { a });
    assert_eq!(top.0, 3, "{:?}", s.band_dbfs);
    // Only the frames after since_seq.
    let s2 = get_audio(s.seq - 5, t + 400);
    assert_eq!(s2.frame_count, 5);
    assert_eq!(&s2.frames[..], &s.frames[59 * FRAME_BYTES..]);

    // The beat feed: one call per hop, 10 ms apart, on mesh time (local + 5 s), with
    // onset peaks every 500 ms.
    let log = unsafe { &*std::ptr::addr_of!(BEAT_FEED_LOG) };
    let calls = &log.0[..log.1];
    assert_eq!(calls.len(), 256);
    for w in calls.windows(2) {
        assert_eq!(w[1].0 - w[0].0, 10_000);
    }
    assert!(calls[0].0 > t0 + 5_000_000 && calls[255].0 < t + 5_000_000, "on mesh time");
    let peaks: Vec<i64> = (1..255)
        .filter(|&i| calls[i].2 > 3.0 && calls[i].2 >= calls[i - 1].2 && calls[i].2 > calls[i + 1].2)
        .map(|i| calls[i].0)
        .collect();
    assert!(peaks.len() >= 4, "{peaks:?}");
    for w in peaks.windows(2) {
        assert!((w[1] - w[0] - 500_000).abs() <= 10_000, "{peaks:?}");
    }

    // An overflow is counted; a stale mesh report falls back to local time; no hops for
    // 0.5 s: not live (the pool keeps the last values).
    lm_audio_overflow();
    let t = feed(0.1, t + 3_000_000, false);
    unsafe { lm_audio_drain(t + 300) };
    let s = get_audio(0, t + 400);
    assert_eq!(s.overflows, 1);
    assert!(!s.mesh_time, "the last mesh report is over 2 s old");
    unsafe { lm_audio_drain(t + 600_000) };
    assert!(!AUDIO_LIVE.load(Ordering::Relaxed));
    assert!(!get_audio(0, t + 600_000).running);

    // On demand. A lamp that has the microphone says so whether it captures or not.
    lm_audio_present(c"T5848".as_ptr());
    assert!(lm_audio_wanted(1_000), "used above");
    assert!(lm_audio_wanted(5_900), "for a few seconds after the last use");
    assert!(!lm_audio_wanted(6_100), "then not");
    assert!(beat_status().0, "the hops made the beat's block");
    // The capture has ended: the block comes back, the beat's is freed, readers see no sound.
    assert_eq!(unsafe { lm_audio_end() }, p);
    assert!(!beat_status().0 && !AUDIO_LIVE.load(Ordering::Relaxed));
    unsafe { lm_audio_drain(t + 700_000) };
    let s = get_audio(0, t + 700_000);
    assert!(s.supported && !s.running && s.mic.as_str() == "T5848", "{s:?}");
    // An app that asks, or a frame of an effect that reads the sound, wants it again.
    assert!(lm_audio_wanted(7_000), "get_audio");
    assert!(!lm_audio_wanted(13_000));
    read();
    assert!(lm_audio_wanted(14_000), "a frame");
    // And it can start again.
    unsafe {
        assert!(lm_audio_begin(p, words * 8, 32_000, 0, c"T5848".as_ptr(), None));
        let t = feed(0.1, t + 4_000_000, false);
        lm_audio_drain(t + 300);
        assert!(get_audio(0, t + 400).running && beat_status().0);
        assert_eq!(lm_audio_end(), p);
        assert!(lm_audio_end().is_null());
    }
}
