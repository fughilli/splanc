//! OSC on udp/9000 into the firmware effects engine (`player_host --engine
//! firmware`, src/udp_control.rs + src/firmware_fx.rs), over a real UDP socket,
//! with the render loop running on its own thread as in host_main.
//!
//! The load is the Kinect hand-tracking demo's: four `mat4` uniforms (`/p1g` ..
//! `/p4g`, 16 floats each) at 40 Hz, plus `/mode ,f` and `/scode ,ffff`. Every
//! datagram must be applied (one uniform write each, none dropped), each within
//! one 40 Hz period of being sent, the last values must be what the effect
//! holds, each render frame's own work (lock wait included) must fit the render
//! period, and the render loop must keep the frame rate it reaches without the
//! load while it runs.
//!
//! The frame rate is a timing measurement, so it compares like with like: the
//! load comes in half-second bursts with equally long quiet gaps between them,
//! and each burst's render rate is held to the gap just before it. A slow drift
//! or a burst of contention on a shared runner then lands on both sides of a
//! pair, and the median pair decides; an OSC write that stalls the render loop
//! shows up in every pair. (The single 2 s baseline before one 5 s load window
//! this replaced failed on a loaded macOS runner whose render thread woke late
//! in the load window only: 32 fps vs 41 alone, with every frame's own work
//! under 2 ms.) The Bazel target is `exclusive` for the same reason.
//!
//! ffi.rs state is process-global (one player per process), so this is its own
//! test binary with ONE test.

use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_rs::udp_control::{osc_message, OscServer, OscSink};
use ledmapper_player_rs_firmware_fx::{FxEngine, Identity};
use micropb::{MessageDecode, PbDecoder};
use pb::ServerMessage_::Msg as SMsg;

const SHADER: &str = r#"
uniform mat4 p1g;
uniform mat4 p2g;
uniform mat4 p3g;
uniform mat4 p4g;
uniform float mode = 0.0;
uniform vec4 scode = 0.0, 0.0, 0.0, 0.0;
vec3 shade(Led led) {
    vec3 a = transform(p1g, led.pos);
    vec3 b = transform(p2g, led.pos);
    vec3 c = transform(p3g, led.pos);
    vec3 d = transform(p4g, led.pos);
    return vec3(fract(a.x + b.y + c.z + d.x) * mode, scode.y, scode.z);
}
"#;
/// Slots: p1g 0..16, p2g 16..32, p3g 32..48, p4g 48..64, mode 64, scode 65..69.
const MATS: [&str; 4] = ["/p1g", "/p2g", "/p3g", "/p4g"];
const SLOT_MODE: usize = 64;
const SLOT_SCODE: usize = 65;

/// The demo's rate, and how long it runs.
const HZ: u32 = 40;
const TICKS: u32 = 200; // 5 s of load
/// Ticks per burst (0.5 s); each burst follows a quiet gap as long.
const BURST_TICKS: u32 = 20;
/// The render loop's rate (the cube runs 83 fps).
const RENDER_FPS: f64 = 83.0;
const LEDS: usize = 64;

fn varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(field: u32, bytes: &[u8], out: &mut Vec<u8>) {
    varint(u64::from((field << 3) | 2), out);
    varint(bytes.len() as u64, out);
    out.extend_from_slice(bytes);
}

fn submit_effect(id: &str, fxb: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    len_field(1, id.as_bytes(), &mut body);
    len_field(2, fxb, &mut body);
    body.extend([3 << 3, 1]); // activate
    let mut frame = Vec::new();
    len_field(21, &body, &mut frame);
    frame
}

/// The deck-A uniform array as get_effect_uniforms reports it.
fn current(fx: &FxEngine) -> Vec<f32> {
    let mut get = Vec::new();
    len_field(24, &[], &mut get);
    let bytes = fx.handle(&get, 0, 0).unwrap().expect("a reply");
    let mut reply = pb::ServerMessage::default();
    reply.decode(&mut PbDecoder::new(bytes.as_slice()), bytes.len()).expect("reply decodes");
    let Some(SMsg::EffectUniforms(e)) = reply.r#msg else { panic!("expected effect_uniforms") };
    let mut u = vec![f32::NAN; 128];
    for cv in e.r#current.iter() {
        for (k, x) in cv.r#value.iter().enumerate() {
            u[cv.r#slot as usize + k] = *x;
        }
    }
    u
}

/// The matrix sent for uniform `k` on tick `t`: element 0 is the message's
/// sequence number (t * 4 + k), the rest vary with it.
fn mat(t: u32, k: usize) -> [f32; 16] {
    let seq = (t * 4) as f32 + k as f32;
    let mut m = [0f32; 16];
    m[0] = seq;
    for (i, v) in m.iter_mut().enumerate().skip(1) {
        *v = seq * 0.25 + i as f32 * 0.5 - 4.0;
    }
    m
}

/// The engine, recording when each mat4 datagram was applied (by its sequence
/// number, element 0, at byte 28: "/pNg" pads to 8, ",f x16" to 20).
struct Recorder {
    fx: Arc<FxEngine>,
    applied: Mutex<Vec<(u32, u32, Instant)>>,
}

impl OscSink for Recorder {
    fn osc(&self, d: &[u8]) -> u32 {
        let writes = self.fx.osc(d);
        if d.len() == 28 + 64 && d.starts_with(b"/p") {
            let seq = f32::from_be_bytes(d[28..32].try_into().unwrap()) as u32;
            self.applied.lock().unwrap().push((seq, writes, Instant::now()));
        }
        writes
    }
}

fn pct(sorted: &[Duration], p: f64) -> Duration {
    sorted[((sorted.len() - 1) as f64 * p).round() as usize]
}

#[test]
fn osc_four_mat4_at_40hz() {
    let fx = FxEngine::new(
        LEDS as u32,
        &Identity {
            mac: "02:00:00:00:00:01".into(),
            name: "osc".into(),
            version: "0.0.0-test".into(),
            cert_sha256: String::new(),
            cert_persisted: false,
        },
    )
    .unwrap();
    let positions: Vec<[f32; 3]> =
        (0..LEDS).map(|i| [(i % 4) as f32 * 0.1, (i / 4 % 4) as f32 * 0.1, (i / 16) as f32 * 0.1]).collect();
    fx.seed_map("voxels-4x4x4", &positions).unwrap();
    let fx = Arc::new(fx);

    // No effect yet: OSC writes nothing (firmware: lm_osc_ingest needs an active effect).
    assert_eq!(fx.osc(&osc_message("/mode", &[1.0])), 0);
    let fxb = ledmapper_fx_compiler::compile(SHADER).expect("shader compiles").fxb;
    fx.handle(&submit_effect("hands", &fxb), 0, 0).unwrap().expect("a reply");
    let u = current(&fx);
    let id: Vec<f32> = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
    assert_eq!(&u[0..16], &id[..], "a mat4 starts at identity");

    let srv = OscServer::bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let rec = Arc::new(Recorder { fx: fx.clone(), applied: Mutex::new(Vec::new()) });
    srv.spawn(rec.clone()).unwrap();
    let to: SocketAddr = srv.local_addr().unwrap();

    // The render loop, as host_main runs it (absolute deadlines, own thread).
    let stop = Arc::new(AtomicBool::new(false));
    let render = {
        let (fx, stop) = (fx.clone(), stop.clone());
        std::thread::Builder::new()
            .stack_size(32 << 20)
            .spawn(move || {
                let period = Duration::from_secs_f64(1.0 / RENDER_FPS);
                let epoch = Instant::now();
                let mut next = Instant::now();
                let mut times = Vec::new();
                let mut lit = 0usize;
                while !stop.load(Ordering::Relaxed) {
                    let t0 = Instant::now();
                    let f = fx.render(epoch.elapsed().as_millis() as i64, LEDS);
                    times.push((t0, t0.elapsed()));
                    lit = lit.max(f.px.iter().filter(|c| **c != [0; 3]).count());
                    next += period;
                    let now = Instant::now();
                    if next > now {
                        std::thread::sleep(next - now);
                    } else {
                        next = now;
                    }
                }
                (times, lit)
            })
            .unwrap()
    };

    // The demo's sender: each 25 ms tick, the four matrices as four datagrams
    // (one message each, no bundles), and every 10th tick /mode and /scode. The
    // ticks come in bursts of BURST_TICKS, each after a quiet gap as long: the
    // gap is the render loop alone, the baseline its rate in the burst is held to
    // (a shared CI runner may not reach the target rate at all, nor hold one).
    let client = UdpSocket::bind("127.0.0.1:0").unwrap();
    let period = Duration::from_secs(1) / HZ;
    let burst = period * BURST_TICKS;
    let bursts = TICKS / BURST_TICKS;
    let start = Instant::now();
    // Burst j is [start + burst * (2j + 1), start + burst * (2j + 2)); its gap the one before.
    let gap_at = |j: u32| start + burst * (2 * j);
    let burst_at = |j: u32| start + burst * (2 * j + 1);
    let mut sent = Vec::with_capacity(TICKS as usize * 4);
    let mut extra = 0u64;
    for t in 0..TICKS {
        let due = burst_at(t / BURST_TICKS) + period * (t % BURST_TICKS);
        let now = Instant::now();
        if due > now {
            std::thread::sleep(due - now);
        }
        for (k, addr) in MATS.iter().enumerate() {
            sent.push(Instant::now());
            client.send_to(&osc_message(addr, &mat(t, k)), to).unwrap();
        }
        if t % 10 == 9 {
            client.send_to(&osc_message("/mode", &[t as f32 / TICKS as f32]), to).unwrap();
            client.send_to(&osc_message("/scode", &[0.1, 0.2, 0.3, t as f32]), to).unwrap();
            extra += 2;
        }
    }
    let total = TICKS as u64 * 4 + extra;
    let t0 = Instant::now();
    while srv.stats.datagrams.load(Ordering::SeqCst) + srv.stats.dropped.load(Ordering::SeqCst) < total {
        assert!(t0.elapsed() < Duration::from_secs(10), "datagrams lost: {:?}", srv.stats);
        std::thread::sleep(Duration::from_millis(5));
    }
    let span = start.elapsed();
    // The last burst runs its full length before the render loop stops.
    let end = burst_at(bursts - 1) + burst;
    let now = Instant::now();
    if end > now {
        std::thread::sleep(end - now);
    }
    stop.store(true, Ordering::Relaxed);
    let (render_times, lit) = render.join().unwrap();

    // Every datagram reached the engine and wrote its uniform once.
    assert_eq!(srv.stats.dropped.load(Ordering::SeqCst), 0);
    assert_eq!(srv.stats.datagrams.load(Ordering::SeqCst), total);
    assert_eq!(srv.stats.writes.load(Ordering::SeqCst), total, "one uniform write per message");
    assert_eq!(srv.peer(), Some(client.local_addr().unwrap()), "replies go to the last sender");

    // Each mat4 update applied exactly once, each within one 40 Hz period.
    let applied = rec.applied.lock().unwrap().clone();
    assert_eq!(applied.len(), sent.len());
    let mut seen = vec![false; sent.len()];
    let mut lat = Vec::with_capacity(sent.len());
    for (seq, writes, at) in &applied {
        let i = *seq as usize;
        assert_eq!(*writes, 1, "update {seq} not applied");
        assert!(!seen[i], "update {seq} applied twice");
        seen[i] = true;
        lat.push(at.saturating_duration_since(sent[i]));
    }
    lat.sort();
    let (p50, p99, max) = (pct(&lat, 0.5), pct(&lat, 0.99), *lat.last().unwrap());

    // The engine holds the last values sent.
    let u = current(&fx);
    for k in 0..4 {
        assert_eq!(&u[k * 16..k * 16 + 16], &mat(TICKS - 1, k)[..], "{} holds the last update", MATS[k]);
    }
    assert_eq!(u[SLOT_MODE], (TICKS - 1) as f32 / TICKS as f32);
    assert_eq!(&u[SLOT_SCODE..SLOT_SCODE + 4], &[0.1, 0.2, 0.3, (TICKS - 1) as f32]);

    // The render loop kept going: its frame rate in each burst against its rate
    // in the gap just before, and how long a frame took in the bursts (including
    // any wait for the lock an OSC write held).
    let frames_in = |from: Instant, to: Instant| render_times.iter().filter(|(t, _)| *t >= from && *t < to).count();
    let fps_in = |from: Instant, to: Instant| frames_in(from, to) as f64 / (to - from).as_secs_f64();
    let pairs: Vec<(f64, f64)> =
        (0..bursts).map(|j| (fps_in(gap_at(j), burst_at(j)), fps_in(burst_at(j), burst_at(j) + burst))).collect();
    let mut ratios: Vec<f64> = pairs.iter().map(|(alone, load)| load / alone.max(1.0)).collect();
    ratios.sort_by(f64::total_cmp);
    let ratio = ratios[ratios.len() / 2];
    let base_fps = pairs.iter().map(|p| p.0).sum::<f64>() / f64::from(bursts);
    let load_fps = pairs.iter().map(|p| p.1).sum::<f64>() / f64::from(bursts);
    let in_burst = |t: Instant| (0..bursts).any(|j| t >= burst_at(j) && t < burst_at(j) + burst);
    let mut rt: Vec<Duration> = render_times.iter().filter(|(t, _)| in_burst(*t)).map(|(_, d)| *d).collect();
    rt.sort();
    let frames = rt.len();
    eprintln!(
        "40 Hz x 4 mat4 (+ mode/scode): {total} datagrams in {:.2} s, all applied; \
         send->applied p50 {p50:?} p99 {p99:?} max {max:?}; \
         render {frames} frames under load ({load_fps:.1} fps; alone {base_fps:.1}; target {RENDER_FPS}; \
         median burst/gap {ratio:.2}, per pair {:?}), frame p50 {:?} p99 {:?} max {:?}; {lit} LEDs lit",
        span.as_secs_f64(),
        pairs.iter().map(|(a, l)| format!("{l:.0}/{a:.0}")).collect::<Vec<_>>(),
        pct(&rt, 0.5),
        pct(&rt, 0.99),
        rt.last().unwrap(),
    );
    assert!(p99 < period, "p99 send->applied {p99:?} is past one 40 Hz period");
    assert!(max < Duration::from_millis(500), "an update waited {max:?}");
    // Each frame's own work (render, and any wait for the lock an OSC write
    // held) fits the render period, i.e. host_main would count no overruns: the
    // isolation itself, untouched by how late a busy runner wakes the thread.
    let render_period = Duration::from_secs_f64(1.0 / RENDER_FPS);
    let frame_p99 = pct(&rt, 0.99);
    assert!(frame_p99 < render_period, "frames overran the {render_period:?} render period under OSC: p99 {frame_p99:?}");
    // A coarse starvation check (an OSC thread hogging the core halves the rate
    // or worse; a 5 ms lock hold scores 0.24). Finer lock holds are the frame
    // p99 check's job: a busy macOS runner alone scores as low as 0.81 here.
    assert!(
        ratio >= 0.5,
        "render loop slowed by OSC: median burst/gap rate {ratio:.2} ({load_fps:.1} fps under load, {base_fps:.1} alone)"
    );
    assert!(lit > 0, "the effect rendered");

    // A bundle is taken too (the firmware's parser flattens one; senders that
    // follow the one-message-per-datagram convention never send one).
    let mut bundle = b"#bundle\0\0\0\0\0\0\0\0\x01".to_vec();
    let m = osc_message("/mode", &[0.75]);
    bundle.extend_from_slice(&(m.len() as u32).to_be_bytes());
    bundle.extend_from_slice(&m);
    assert_eq!(fx.osc(&bundle), 1);
    assert_eq!(current(&fx)[SLOT_MODE], 0.75);
    // Per-element and per-component addresses, as the firmware resolves them.
    assert_eq!(fx.osc(&osc_message("/p2g/12", &[7.0, 8.0, 9.0])), 1);
    assert_eq!(fx.osc(&osc_message("/scode/w", &[-1.0])), 1);
    let u = current(&fx);
    assert_eq!(&u[16 + 12..16 + 15], &[7.0, 8.0, 9.0]);
    assert_eq!(u[SLOT_SCODE + 3], -1.0);
}
