//! OSC on udp/9000 into the firmware effects engine (`player_host --engine
//! firmware`, src/udp_control.rs + src/firmware_fx.rs), over a real UDP socket
//! with the OSC server on its own thread as in host_main.
//!
//! The load is the Kinect hand-tracking demo's: four `mat4` uniforms (`/p1g` ..
//! `/p4g`, 16 floats each) at 40 Hz, plus `/mode ,f` and `/scode ,ffff`.
//!
//! What it guards, deterministically (no frame rates, no scheduler timing):
//! - every datagram is applied exactly once, none dropped, before the next
//!   frame: the sender and the render are stepped in lockstep on a logical
//!   clock (tick t renders at t * 25 ms), and after each tick's datagrams are
//!   in, the engine must hold exactly that tick's values;
//! - the network path never stalls rendering. The OSC thread reaches the
//!   engine lock (the firmware's player_mutex, which render takes every frame)
//!   only through `OscSink::osc`; receiving and parsing happen outside it. So
//!   the render loop's wait on the network is bounded by how long one `osc`
//!   call holds the lock, which is measured per datagram with nothing else
//!   contending. Its median must stay under [`HOLD_BOUND`]: an ingest is a few
//!   microseconds, while any blocking under the lock (a sleep, I/O, a wait on
//!   another lock) holds it at least that long on every datagram, so a load
//!   that delays some holds cannot fail it and a regression cannot pass it.
//!
//! A separate, loose smoke check then runs the render loop and the sender
//! concurrently for one second and only asserts liveness (frames keep coming,
//! nothing waits half a second), never a rate.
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
const TICKS: u32 = 200; // 5 s of the demo, in logical time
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

/// The median `osc` lock hold allowed. An ingest is a few microseconds.
const HOLD_BOUND: Duration = Duration::from_millis(1);

/// The engine, recording each mat4 datagram applied (by its sequence number,
/// element 0, at byte 28: "/pNg" pads to 8, ",f x16" to 20) and how long every
/// `osc` call took.
struct Recorder {
    fx: Arc<FxEngine>,
    applied: Mutex<Vec<(u32, u32)>>,
    holds: Mutex<Vec<Duration>>,
}

impl OscSink for Recorder {
    fn osc(&self, d: &[u8]) -> u32 {
        let t0 = Instant::now();
        let writes = self.fx.osc(d);
        let held = t0.elapsed();
        self.holds.lock().unwrap().push(held);
        if d.len() == 28 + 64 && d.starts_with(b"/p") {
            let seq = f32::from_be_bytes(d[28..32].try_into().unwrap()) as u32;
            self.applied.lock().unwrap().push((seq, writes));
        }
        writes
    }
}

fn pct(sorted: &[Duration], p: f64) -> Duration {
    sorted[((sorted.len() - 1) as f64 * p).round() as usize]
}

/// Wait until the server has handled `n` datagrams. A liveness bound only:
/// loopback delivery is not timed, and nothing is asserted about how long it took.
fn handled(srv: &OscServer, n: u64) {
    let t0 = Instant::now();
    while srv.stats.datagrams.load(Ordering::SeqCst) + srv.stats.dropped.load(Ordering::SeqCst) < n {
        assert!(t0.elapsed() < Duration::from_secs(30), "datagrams lost: {:?} of {n}", srv.stats);
        std::thread::sleep(Duration::from_micros(200));
    }
}

/// One tick of the demo's sender: the four matrices as four datagrams (one
/// message each, no bundles), and every 10th tick /mode and /scode. Returns the
/// number of datagrams sent.
fn send_tick(client: &UdpSocket, to: SocketAddr, t: u32) -> u64 {
    for (k, addr) in MATS.iter().enumerate() {
        client.send_to(&osc_message(addr, &mat(t, k)), to).unwrap();
    }
    if t % 10 == 9 {
        client.send_to(&osc_message("/mode", &[t as f32 / TICKS as f32]), to).unwrap();
        client.send_to(&osc_message("/scode", &[0.1, 0.2, 0.3, t as f32]), to).unwrap();
        return 6;
    }
    4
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
    let rec = Arc::new(Recorder { fx: fx.clone(), applied: Mutex::new(Vec::new()), holds: Mutex::new(Vec::new()) });
    srv.spawn(rec.clone()).unwrap();
    let to: SocketAddr = srv.local_addr().unwrap();
    let client = UdpSocket::bind("127.0.0.1:0").unwrap();

    // Lockstep on a logical clock: send tick t, wait for the server to handle
    // it, then the frame at t * 25 ms must see exactly tick t's values. The
    // render runs on this thread between ticks, so no `osc` call ever waits for
    // the lock and each measured call is the lock hold alone.
    let tick_ms = 1000 / i64::from(HZ);
    let mut total = 0u64;
    let mut lit = 0usize;
    for t in 0..TICKS {
        total += send_tick(&client, to, t);
        handled(&srv, total);
        let u = current(&fx);
        for k in 0..4 {
            let want = mat(t, k);
            assert_eq!(&u[k * 16..k * 16 + 16], &want[..], "tick {t}: {} not applied by the next frame", MATS[k]);
        }
        let f = fx.render(i64::from(t) * tick_ms, LEDS);
        lit = lit.max(f.px.iter().filter(|c| **c != [0; 3]).count());
    }

    // Every datagram reached the engine and wrote its uniform once, in order.
    assert_eq!(srv.stats.dropped.load(Ordering::SeqCst), 0);
    assert_eq!(srv.stats.datagrams.load(Ordering::SeqCst), total);
    assert_eq!(srv.stats.writes.load(Ordering::SeqCst), total, "one uniform write per message");
    assert_eq!(srv.peer(), Some(client.local_addr().unwrap()), "replies go to the last sender");
    let applied = rec.applied.lock().unwrap().clone();
    assert_eq!(applied.len(), TICKS as usize * 4);
    for (i, (seq, writes)) in applied.iter().enumerate() {
        assert_eq!(*seq as usize, i, "updates applied in order, each once");
        assert_eq!(*writes, 1, "update {seq} not applied");
    }
    let u = current(&fx);
    assert_eq!(u[SLOT_MODE], (TICKS - 1) as f32 / TICKS as f32);
    assert_eq!(&u[SLOT_SCODE..SLOT_SCODE + 4], &[0.1, 0.2, 0.3, (TICKS - 1) as f32]);
    assert!(lit > 0, "the effect rendered");

    // The network path's hold on the engine lock: the only wait it can put on
    // the render loop.
    let mut holds = std::mem::take(&mut *rec.holds.lock().unwrap());
    assert_eq!(holds.len() as u64, total);
    holds.sort();
    let (p50, p99, max) = (pct(&holds, 0.5), pct(&holds, 0.99), *holds.last().unwrap());
    eprintln!(
        "40 Hz x 4 mat4 (+ mode/scode), {TICKS} ticks in lockstep: {total} datagrams applied in order; \
         osc lock hold p50 {p50:?} p99 {p99:?} max {max:?}; {lit} LEDs lit"
    );
    assert!(
        p50 < HOLD_BOUND,
        "OSC ingest holds the engine lock {p50:?} (median), past {HOLD_BOUND:?}: the render loop waits on it"
    );

    // Smoke, loose and separate: the render loop on its own thread at the
    // cube's rate while the demo's sender runs in real time for one second.
    // Only liveness: frames keep coming and no frame or update waits half a second.
    let stop = Arc::new(AtomicBool::new(false));
    let render = {
        let (fx, stop) = (fx.clone(), stop.clone());
        std::thread::Builder::new()
            .stack_size(32 << 20)
            .spawn(move || {
                let period = Duration::from_secs_f64(1.0 / RENDER_FPS);
                let epoch = Instant::now();
                let (mut frames, mut worst) = (0u32, Duration::ZERO);
                while !stop.load(Ordering::Relaxed) {
                    let t0 = Instant::now();
                    fx.render(epoch.elapsed().as_millis() as i64, LEDS);
                    worst = worst.max(t0.elapsed());
                    frames += 1;
                    std::thread::sleep(period);
                }
                (frames, worst)
            })
            .unwrap()
    };
    let start = Instant::now();
    let period = Duration::from_secs(1) / HZ;
    for t in 0..HZ {
        let due = start + period * t;
        let now = Instant::now();
        if due > now {
            std::thread::sleep(due - now);
        }
        total += send_tick(&client, to, t);
    }
    handled(&srv, total);
    stop.store(true, Ordering::Relaxed);
    let (frames, worst) = render.join().unwrap();
    eprintln!("smoke: {frames} frames in {:?} alongside 1 s of 40 Hz OSC, worst frame {worst:?}", start.elapsed());
    assert!(frames >= 10, "the render loop stalled under OSC: {frames} frames");
    assert!(worst < Duration::from_millis(500), "a frame waited {worst:?}");
    assert_eq!(srv.stats.dropped.load(Ordering::SeqCst), 0);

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
