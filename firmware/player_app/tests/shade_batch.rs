//! The P4's batched shade (lm_fx_shade_batch, docs/design/p4-pie-simd.md) gives
//! exactly lm_fx_shade's colours: one deck, two decks crossfading (RGB and HSV),
//! a program whose branches diverge per LED (scalar fallback + backoff), short
//! batches, and with the lanes switched off. (State-writing programs can't be
//! compared this way, each pass advances the state; fx_vm's lanes test covers them.)
//!
//! Own binary: the player is process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_lanes, lm_fx_shade, lm_fx_shade_batch, lm_fx_shade_batch_decks, lm_fx_update,
    lm_fx_xfade_cpu, lm_fx_xfade_ppa_alpha, lm_player_handle, lm_player_init,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

const N: usize = 300;

fn handle(msg: CMsg) -> Option<SMsg> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 4096>::new());
    env.encode(&mut enc).unwrap();
    let frame = enc.into_writer().to_vec();
    let mut out = vec![0u8; 4096];
    let n = unsafe {
        lm_player_handle(
            frame.as_ptr(),
            frame.len(),
            0,
            0,
            out.as_mut_ptr(),
            out.len(),
        )
    };
    if n == 0 {
        return None;
    }
    let mut reply = pb::ServerMessage::default();
    reply
        .decode_from_bytes(&out[..n as usize])
        .expect("reply decodes");
    reply.r#msg
}

fn len_field(f: u32, b: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    let mut put = |mut n: usize| {
        while n >= 0x80 {
            v.push((n as u8) | 0x80);
            n >>= 7;
        }
        v.push(n as u8);
    };
    put(((f << 3) | 2) as usize);
    put(b.len());
    v.extend_from_slice(b);
    v
}

/// SubmitEffect (hand-encoded: the generated fxb field keeps a 64 B cap).
fn submit(deck: u32, id: &str, src: &str) {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1, 4 << 3, deck as u8]);
    let frame = len_field(21, &body);
    let mut out = vec![0u8; 4096];
    let n = unsafe {
        lm_player_handle(
            frame.as_ptr(),
            frame.len(),
            0,
            0,
            out.as_mut_ptr(),
            out.len(),
        )
    };
    assert!(n > 0);
    let mut reply = pb::ServerMessage::default();
    reply
        .decode_from_bytes(&out[..n as usize])
        .expect("reply decodes");
    assert!(
        matches!(reply.r#msg, Some(SMsg::ResultReady(_))),
        "{id}: {:?}",
        reply.r#msg
    );
}

fn crossfade(pos: f64, mode: u32) {
    crossfade_ppa(pos, mode, false);
}

fn crossfade_ppa(pos: f64, mode: u32, ppa: bool) {
    handle(CMsg::SetCrossfade(pb::SetCrossfade {
        r#position: pos,
        r#mode: mode,
        r#ppa_blend: ppa,
        ..Default::default()
    }));
}

/// The experimental PPA crossfade's CPU side: each deck shaded unblended
/// (lm_fx_shade_batch_decks) and blended per LED by lm_fx_xfade_cpu (the path's
/// fallback) is exactly lm_fx_shade's crossfade. The PPA blend itself only runs
/// on the P4 (not bit-exact by design).
fn check_frame_decks(f: u32, what: &str) {
    assert!(unsafe { lm_fx_update(10.0 + f as f32 / 30.0, 1.0 / 30.0, f, N as u32) });
    let mut i0 = 0;
    while i0 < N {
        let m = 16.min(N - i0);
        let xyz: Vec<f32> = (i0..i0 + m).flat_map(pos).collect();
        let (mut a, mut b) = (vec![0u8; 3 * m], vec![0u8; 3 * m]);
        let ok = unsafe {
            lm_fx_shade_batch_decks(i0 as u32, m as u32, xyz.as_ptr(), a.as_mut_ptr(), b.as_mut_ptr())
        };
        for j in 0..m {
            let p = pos(i0 + j);
            let mut want = [0u8; 3];
            let have = unsafe { lm_fx_shade((i0 + j) as u32, p[0], p[1], p[2], want.as_mut_ptr()) };
            let (ha, hb) = (ok & (1 << j) != 0, ok & (1 << (16 + j)) != 0);
            assert_eq!(have, ha || hb, "{what}: frame {f} LED {}", i0 + j);
            let got = match (ha, hb) {
                (true, true) => {
                    let mut c = [0u8; 3];
                    unsafe { lm_fx_xfade_cpu(a[3 * j..].as_ptr(), b[3 * j..].as_ptr(), c.as_mut_ptr()) };
                    c
                }
                (true, false) => [a[3 * j], a[3 * j + 1], a[3 * j + 2]],
                (false, true) => [b[3 * j], b[3 * j + 1], b[3 * j + 2]],
                (false, false) => continue,
            };
            assert_eq!(got, want, "{what}: frame {f} LED {}", i0 + j);
        }
        i0 += m;
    }
}

fn pos(i: usize) -> [f32; 3] {
    let t = i as f32 / N as f32;
    [
        (t * 37.0).sin() * 0.4,
        t * 1.3 - 0.2,
        (t * 11.0).cos() * 0.25,
    ]
}

fn lanes_status() -> String {
    let mut b = [0u8; 128];
    let n = unsafe { lm_fx_lanes(-1, b.as_mut_ptr(), b.len()) };
    String::from_utf8_lossy(&b[..n]).into_owned()
}

/// One frame: update, then every LED through lm_fx_shade and through
/// lm_fx_shade_batch in batches of `step`; the two must be identical.
fn check_frame(f: u32, step: usize, what: &str) {
    check_frame_limit(f, step, what, |_| false)
}

/// `limit`: the LEDs that run into the step limit on some deck.
fn check_frame_limit(f: u32, step: usize, what: &str, limit: impl Fn(usize) -> bool) {
    assert!(unsafe { lm_fx_update(10.0 + f as f32 / 30.0, 1.0 / 30.0, f, N as u32) });
    let mut want = vec![None; N];
    for (i, w) in want.iter_mut().enumerate() {
        let p = pos(i);
        let mut rgb = [0u8; 3];
        if unsafe { lm_fx_shade(i as u32, p[0], p[1], p[2], rgb.as_mut_ptr()) } {
            *w = Some(rgb);
        }
    }
    let mut i0 = 0;
    while i0 < N {
        let m = step.min(N - i0);
        let xyz: Vec<f32> = (i0..i0 + m).flat_map(pos).collect();
        let mut rgb = vec![0u8; 3 * m];
        let ok = unsafe { lm_fx_shade_batch(i0 as u32, m as u32, xyz.as_ptr(), rgb.as_mut_ptr()) };
        // The call ends after the first LED the step limit stopped (bits 16..: LEDs not shaded).
        let done = m - ((ok >> 16) & 31) as usize;
        assert!(done >= 1 && done <= m);
        let first_cut = (i0..i0 + m).position(|i| limit(i));
        assert_eq!(done, first_cut.map_or(m, |j| j + 1), "{what}: frame {f} LEDs {i0}..");
        assert_eq!(ok >> 31 == 1, first_cut.is_some(), "{what}: frame {f} LEDs {i0}..");
        for j in 0..done {
            let got = (ok & (1 << j) != 0).then(|| [rgb[3 * j], rgb[3 * j + 1], rgb[3 * j + 2]]);
            assert_eq!(got, want[i0 + j], "{what}: frame {f} LED {}", i0 + j);
        }
        i0 += done;
    }
}

/// A loop that never ends on some LEDs: they get no colour, the others theirs.
const LOOPY: &str = r#"
vec3 shade(Led led) {
  if (led.idx > 55 && led.idx < 90) {
    float a = led.pos.x;
    for (int i = 0; i < 2; i = i * 1) { a = a * 0.5 + sin(a); }
    return vec3(a, 0.2, 0.0);
  }
  return vec3(fract(float(led.idx) * 0.13 + time), 0.4, 0.2);
}
"#;

const PLASMA: &str = r#"
uniform float speed : 0.0 .. 4.0 = 1.0;
vec3 shade(Led led) {
  float t = time * speed;
  float v = sin(led.pos.x * 9.0 + t) + sin(led.pos.y * 7.0 - t * 1.3) + sin((led.pos.x + led.pos.z) * 5.0 + t * 0.7);
  return hsv2rgb(fract(v * 0.25 + 0.5), 0.9, 0.5 + 0.5 * sin(v));
}
"#;

const RAINY: &str = r#"
vec3 shade(Led led) {
  float h = fract(sin(float(led.idx) * 12.9898) * 43758.5453);
  if (h > 0.7) {
    return vec3(h, 0.2, 1.0 - h);
  }
  return vec3(0.0, fract(h * 3.0 + time), 0.1);
}
"#;

#[test]
fn batch_shade_matches_per_led_shade() {
    lm_player_init(N as u32);
    submit(0, "plasma", PLASMA);
    let mut f = 0;
    for step in [16, 7, 1] {
        for _ in 0..3 {
            check_frame(f, step, "one deck");
            f += 1;
        }
    }
    assert!(lanes_status().contains("lanes=1"), "{}", lanes_status());

    // Two decks: the crossfade blend per LED, both colour modes.
    submit(1, "rainy", RAINY);
    for (x, mode) in [(0.0, 0), (0.35, 0), (0.8, 1), (1.0, 0)] {
        crossfade(x, mode);
        for _ in 0..3 {
            check_frame(f, 16, "two decks");
            f += 1;
        }
    }
    // The experimental PPA crossfade: only a linear-RGB fade strictly between two
    // rendering decks with ppa_blend set asks for it; its CPU side is exact.
    crossfade_ppa(0.35, 0, true);
    for _ in 0..2 {
        check_frame_decks(f, "ppa decks");
        assert_eq!(unsafe { lm_fx_xfade_ppa_alpha() }, 89);
        f += 1;
    }
    for (x, mode, ppa) in [(0.35, 0, false), (0.35, 1, true), (0.0, 0, true), (1.0, 0, true)] {
        crossfade_ppa(x, mode, ppa);
        assert!(unsafe { lm_fx_update(10.0 + f as f32 / 30.0, 1.0 / 30.0, f, N as u32) });
        assert_eq!(unsafe { lm_fx_xfade_ppa_alpha() }, -1, "x={x} mode={mode} ppa={ppa}");
        f += 1;
    }
    // The diverging program alone (deck A at 1.0 → deck B only): the policy backs it
    // off to scalar and probes again, still exact throughout.
    for _ in 0..40 {
        check_frame(f, 16, "rainy alone");
        f += 1;
    }
    // A loop on some LEDs, alone and beside another deck.
    submit(1, "loopy", LOOPY);
    for (x, step) in [(1.0, 16), (1.0, 1), (0.35, 16), (0.35, 5)] {
        crossfade(x, 0);
        for _ in 0..2 {
            check_frame_limit(f, step, "a loop on some LEDs", |i| i > 55 && i < 90);
            f += 1;
        }
    }
    // The other way round: the loop is in the effect the fade started from.
    submit(0, "loopy", LOOPY);
    submit(1, "rainy", RAINY);
    for (x, step) in [(0.0, 16), (0.35, 16), (0.35, 1), (0.65, 16)] {
        crossfade(x, 0);
        check_frame_limit(f, step, "a loop on some LEDs of deck A", |i| i > 55 && i < 90);
        f += 1;
    }
    crossfade(1.0, 0);
    // Off: all scalar.
    let mut b = [0u8; 64];
    unsafe { lm_fx_lanes(0, b.as_mut_ptr(), b.len()) };
    check_frame(f, 16, "lanes off");
    let s = lanes_status();
    assert!(s.starts_with("fx lanes=0"), "{s}");
    let lanes: u32 = s
        .split("batches lanes=")
        .nth(1)
        .unwrap()
        .split(' ')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert!(lanes > 0, "some batches ran in lanes: {s}");
}
