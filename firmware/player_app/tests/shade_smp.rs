//! The P4's dual-core frame (fx_smp.rs, docs/design/p4-dual-core.md) gives
//! exactly lm_fx_shade's colours: after lm_fx_smp_begin says yes, two threads
//! (standing in for the P4's two cores) shade 16-LED chunks with lm_fx_smp_batch.
//! Every split frame runs twice: with the lamp's dynamic split (a shared chunk
//! counter; same colours, every chunk once) and with a fixed share (core 1 the
//! even chunks, core 0 the odd), on which the per-core assertions hold whatever
//! the host's scheduling (see [`Split`]). One deck, a memo-cached deck, two decks crossfading (RGB and HSV) with a diverging
//! program (scalar fallback on a core's VM copy); a state-writing program and
//! lm_fx_smp(0) stay on one core.
//!
//! Own binary: the player is process-global.

use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_shade, lm_fx_smp, lm_fx_smp_batch, lm_fx_smp_begin, lm_fx_smp_bind, lm_fx_smp_bytes,
    lm_fx_update, lm_player_handle, lm_player_init,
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
    handle(CMsg::SetCrossfade(pb::SetCrossfade {
        r#position: pos,
        r#mode: mode,
        ..Default::default()
    }));
}

fn pos(i: usize) -> [f32; 3] {
    let t = i as f32 / N as f32;
    [
        (t * 37.0).sin() * 0.4,
        t * 1.3 - 0.2,
        (t * 11.0).cos() * 0.25,
    ]
}

fn smp_status() -> String {
    let mut b = [0u8; 160];
    let n = unsafe { lm_fx_smp(-1, b.as_mut_ptr(), b.len()) };
    String::from_utf8_lossy(&b[..n]).into_owned()
}

/// Shared output of the two threads (disjoint chunks).
#[derive(Clone, Copy)]
struct Out(*mut Option<[u8; 3]>);
unsafe impl Send for Out {}
unsafe impl Sync for Out {}

/// How the two threads divide a frame's 16-LED chunks.
#[derive(Clone, Copy)]
enum Split<'a> {
    /// As the lamp does (main.cpp s_smp_next): each core takes the next chunk from
    /// a shared counter until none are left. Which core shades which chunk is up to
    /// the scheduler, so only what holds for every split is asserted: the same
    /// colours as one core, and every chunk shaded exactly once.
    Dynamic(&'a AtomicUsize, &'a [AtomicU8]),
    /// The dynamic split of a frame that goes on LED by LED after 64 LEDs (long_frame.h
    /// BatchHold::batch: a loop in the effect).
    ByLed(&'a AtomicUsize, &'a [AtomicU8]),
    /// A fixed share: core 1 the even chunks (from LED 0), core 0 the odd ones.
    /// The test's one diverging batch (LEDs 0-15 of the first two-deck frame) is
    /// then core 1's in every run, so "core 1 ran scalar fallbacks" is asserted on
    /// this split; on the dynamic one it failed whenever core 0 took that chunk
    /// (core 1 started late under load).
    Fixed,
}

/// One core's chunks of the frame under `split`.
fn share(core: u32, split: Split, out: Out) {
    let mut fixed = if core == 1 { 0 } else { 16 };
    loop {
        let by_led = |n: usize| if n < 64 { 16 } else { 1 };
        let (i0, chunk) = match split {
            Split::Dynamic(next, _) => (next.fetch_add(16, Ordering::Relaxed), 16),
            Split::ByLed(next, _) => {
                let n = next.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| Some(n + by_led(n))).unwrap();
                (n, by_led(n))
            }
            Split::Fixed => {
                fixed += 32;
                (fixed - 32, 16)
            }
        };
        if i0 >= N {
            break;
        }
        let m = chunk.min(N - i0);
        if let Split::Dynamic(_, seen) | Split::ByLed(_, seen) = split {
            for s in &seen[i0..i0 + m] {
                s.fetch_add(1, Ordering::Relaxed);
            }
        }
        let (mut i, end) = (i0, i0 + m);
        while i < end {
            let m = end - i;
            let xyz: Vec<f32> = (i..end).flat_map(pos).collect();
            let mut rgb = vec![0u8; 3 * m];
            let ok = unsafe { lm_fx_smp_batch(core, i as u32, m as u32, xyz.as_ptr(), rgb.as_mut_ptr()) };
            // The call ends after the first LED the step limit stopped: one at most, the last.
            let done = m - ((ok >> 16) & 31) as usize;
            assert!(done >= 1, "a call shades at least one LED");
            let cut = (0..done).filter(|j| ok & (1 << j) == 0).count();
            assert!(cut == 0 || (cut == 1 && ok & (1 << (done - 1)) == 0), "LEDs {i}..: {cut} cut in one call");
            assert!(ok >> 31 == 1 || (cut == 0 && done == m), "ended early or cut without saying so");
            for j in 0..done {
                let c = (ok & (1 << j) != 0).then(|| [rgb[3 * j], rgb[3 * j + 1], rgb[3 * j + 2]]);
                // SAFETY: chunk i0..i0+m is this thread's alone.
                unsafe { *out.0.add(i + j) = c };
            }
            i += done;
        }
    }
}

/// Both "cores" through lm_fx_smp_batch under `split`, at once; the colours.
fn run_split(split: Split) -> Vec<Option<[u8; 3]>> {
    let mut got = vec![None; N];
    let out = Out(got.as_mut_ptr());
    std::thread::scope(|s| {
        s.spawn(move || share(1, split, out));
        share(0, split, out);
    });
    got
}

/// One frame: update, every LED through lm_fx_shade, then (when the frame may
/// split, which must equal `split`) both "cores" through lm_fx_smp_batch, once
/// with the fixed share and once with the lamp's dynamic one.
fn check_frame(f: u32, split: bool, what: &str) {
    assert!(unsafe { lm_fx_update(10.0 + f as f32 / 30.0, 1.0 / 30.0, f, N as u32) });
    let mut want = vec![None; N];
    for (i, w) in want.iter_mut().enumerate() {
        let p = pos(i);
        let mut rgb = [0u8; 3];
        if unsafe { lm_fx_shade(i as u32, p[0], p[1], p[2], rgb.as_mut_ptr()) } {
            *w = Some(rgb);
        }
    }
    let got_split = unsafe { lm_fx_smp_begin() } != 0;
    assert_eq!(got_split, split, "{what}: frame {f}: split? {}", smp_status());
    if !split {
        return;
    }
    let got = run_split(Split::Fixed);
    for i in 0..N {
        assert_eq!(got[i], want[i], "{what}: frame {f} LED {i} (fixed share)");
    }
    for by_led in [false, true] {
        let next = AtomicUsize::new(0);
        let seen: Vec<AtomicU8> = (0..N).map(|_| AtomicU8::new(0)).collect();
        let split = if by_led { Split::ByLed(&next, &seen) } else { Split::Dynamic(&next, &seen) };
        let got = run_split(split);
        for i in 0..N {
            assert_eq!(seen[i].load(Ordering::Relaxed), 1, "{what}: frame {f} LED {i}: shaded once (by_led={by_led})");
            assert_eq!(got[i], want[i], "{what}: frame {f} LED {i} (dynamic split, by_led={by_led})");
        }
    }
}

const PLASMA: &str = r#"
uniform float speed : 0.0 .. 4.0 = 1.0;
vec3 shade(Led led) {
  float t = time * speed;
  float v = sin(led.pos.x * 9.0 + t) + sin(led.pos.y * 7.0 - t * 1.3) + sin((led.pos.x + led.pos.z) * 5.0 + t * 0.7);
  return hsv2rgb(fract(v * 0.25 + 0.5), 0.9, 0.5 + 0.5 * sin(v));
}
"#;

/// A per-LED invariant the compiler memoizes (FLAG_MEMO): the LED cache is
/// written by whichever core shades the LED first.
const MEMO: &str = r#"
uniform float speed : 0.0 .. 4.0 = 1.0;
vec3 shade(Led led) {
  float h = fract(sin(dot(led.pos, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  float w = sin(led.pos.x * 13.0) * cos(led.pos.y * 11.0) * sin(led.pos.z * 7.0);
  return hsv2rgb(fract(h + w * 0.2 + time * speed * 0.1), 0.8, 0.6);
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

/// shade() writes state: order-dependent, so it must stay on one core.
const STATEFUL: &str = r#"
state float acc;
void update() { acc = acc + dt; }
vec3 shade(Led led) {
  float v = fract(led.pos.z + acc);
  if (v > 0.5) { acc = v; }
  return vec3(v, v, v);
}
"#;

#[test]
fn split_frames_match_per_led_shade() {
    lm_player_init(N as u32);
    submit(0, "plasma", PLASMA);
    let mut f = 0;
    // No memory for the VM copies (a P4 without PSRAM): one core.
    assert!(!unsafe { lm_fx_smp_bind(std::ptr::null_mut(), lm_fx_smp_bytes()) });
    check_frame(f, false, "unbound");
    f += 1;
    let mem = vec![0u64; lm_fx_smp_bytes().div_ceil(8)].leak();
    let (p, len) = (mem.as_mut_ptr() as *mut u8, 8 * mem.len());
    assert!(!unsafe { lm_fx_smp_bind(p, lm_fx_smp_bytes() - 1) });
    assert!(unsafe { lm_fx_smp_bind(p, len) });
    for _ in 0..3 {
        check_frame(f, true, "one deck");
        f += 1;
    }
    submit(0, "memo", MEMO);
    for _ in 0..4 {
        check_frame(f, true, "memo deck");
        f += 1;
    }
    // Two decks: the crossfade blend per LED, both colour modes; RAINY diverges.
    submit(1, "rainy", RAINY);
    for (x, mode) in [(0.0, 0), (0.35, 0), (0.8, 1), (1.0, 0)] {
        crossfade(x, mode);
        for _ in 0..3 {
            check_frame(f, true, "two decks");
            f += 1;
        }
    }
    for _ in 0..35 {
        check_frame(f, true, "rainy alone");
        f += 1;
    }
    submit(1, "loopy", LOOPY);
    for _ in 0..2 {
        check_frame(f, true, "a loop on some LEDs");
        f += 1;
    }
    let s = smp_status();
    assert!(s.contains("safe=1/1"), "{s}");
    // A state write in shade() (deck B, alone at 1.0): one core.
    submit(1, "stateful", STATEFUL);
    check_frame(f, false, "stateful");
    f += 1;
    // Deck A alone again (pure), then the switch.
    crossfade(0.0, 0);
    check_frame(f, true, "plasma back");
    f += 1;
    let mut b = [0u8; 160];
    unsafe { lm_fx_smp(0, b.as_mut_ptr(), b.len()) };
    check_frame(f, false, "smp off");
    unsafe { lm_fx_smp(1, b.as_mut_ptr(), b.len()) };
    let s = smp_status();
    assert!(s.starts_with("fx smp=1"), "{s}");
    let scalar1: u32 = s.split("scalar=").nth(1).unwrap().split('/').nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
    assert!(scalar1 > 0, "core 1 ran scalar fallbacks (rainy): {s}");
    println!("{s}");
}
