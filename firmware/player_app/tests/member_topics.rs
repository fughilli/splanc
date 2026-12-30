//! The agent's view of a member (docs/design/mesh-messaging.md §5) through the player's C ABI:
//! `set_topic` sets a subscribed topic's value here (origin "control", never published on)
//! and the publication settings the mesh tick reads (`lm_topic_pub`); `lm_member_row` lists
//! the member records the device log serves (DEVICE_LOG_MEMBER): its identity, version, the
//! program on each deck and its driver (by the name the agent gave it), and its topic
//! subscriptions with their origin and age.
//!
//! Own binary: the player, the pool and the driver host are process-global.

use core::ffi::c_void;
use std::alloc::{alloc_zeroed, dealloc, Layout};

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::clock_ffi::lm_clock_test_set_mono_us;
use ledmapper_player_ffi::member_record as mr;
use ledmapper_player_ffi::sched_ffi::lm_sched_boot;
use ledmapper_player_ffi::{
    lm_drv_set_host, lm_fx_shade, lm_fx_update, lm_member_row, lm_player_handle, lm_player_init, lm_topic_pub,
    lm_topic_pub_gen, lm_topic_pub_record, lm_topic_pub_restore,
    LmDrvHost,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

const ALIGN: usize = 16;
unsafe extern "C" fn h_alloc(n: usize) -> *mut c_void {
    let p = alloc_zeroed(Layout::from_size_align(n + ALIGN, ALIGN).unwrap());
    *(p as *mut usize) = n;
    p.add(ALIGN) as *mut c_void
}
unsafe extern "C" fn h_free(p: *mut c_void) {
    let base = (p as *mut u8).sub(ALIGN);
    let n = *(base as *mut usize);
    dealloc(base, Layout::from_size_align(n + ALIGN, ALIGN).unwrap());
}
unsafe extern "C" fn h_lock(_: bool) {}
unsafe extern "C" fn h_started() -> bool {
    true
}
unsafe extern "C" fn h_bus_ensure() -> bool {
    true
}
static HOST: LmDrvHost = LmDrvHost {
    alloc: Some(h_alloc),
    free: Some(h_free),
    bus_ensure: Some(h_bus_ensure),
    scan: None,
    cycles: None,
    gpio_read: None,
    gpio_mode: None,
    lock: Some(h_lock),
    started: Some(h_started),
    uart_write: None,
    uart_read: None,
    probe: None,
};

fn frame(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 8192>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

/// The reply's length (0: none) and the reply.
fn handle_raw(f: &[u8]) -> (i32, Option<SMsg>) {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(f.as_ptr(), f.len(), 0, 0, out.as_mut_ptr(), out.len()) };
    if n <= 0 {
        return (n, None);
    }
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    (n, reply.r#msg)
}

/// A protobuf LEN field: key (field `f`, wire type 2), varint length, bytes.
fn len_field(f: u8, b: &[u8]) -> Vec<u8> {
    let mut v = vec![(f << 3) | 2];
    let mut n = b.len();
    while n >= 0x80 {
        v.push((n as u8) | 0x80);
        n >>= 7;
    }
    v.push(n as u8);
    v.extend_from_slice(b);
    v
}

fn handle(msg: CMsg) -> (i32, Option<SMsg>) {
    handle_raw(&frame(msg))
}

fn set_topic(name: &str, vals: &[f32], publish: Option<(u32, bool, &str)>) -> i32 {
    let mut m = pb::SetTopic::default();
    m.r#name = name.try_into().unwrap();
    for v in vals {
        m.r#values.push(*v).unwrap();
    }
    if let Some((hz, mesh, prefix)) = publish {
        m.set_publish(pb::TopicPublish { r#set: true, r#hz: hz, r#mesh_scope: mesh, r#prefix: prefix.try_into().unwrap() });
    }
    handle(CMsg::SetTopic(m)).0
}

fn read(now_us: i64) -> [f32; 2] {
    unsafe { lm_clock_test_set_mono_us(now_us) };
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, 2) });
    let mut o = [0f32; 2];
    for (i, v) in o.iter_mut().enumerate() {
        let mut rgb = [0u8; 3];
        assert!(unsafe { lm_fx_shade(i as u32, i as f32, 0.0, 0.0, rgb.as_mut_ptr()) });
        *v = rgb[0] as f32 / 255.0;
    }
    o
}

fn rows() -> Vec<[u8; mr::SIZE]> {
    let (name, ver) = (b"Lamp".as_slice(), b"1.20.0-test".as_slice());
    let mut v = Vec::new();
    loop {
        let mut r = [0u8; mr::SIZE];
        let k = v.len() as u32;
        if unsafe { lm_member_row(k, name.as_ptr(), 4, ver.as_ptr(), ver.len() as u32, 120, 0xabcd, mr::CAP_MESH as u32, r.as_mut_ptr()) } == 0 {
            return v;
        }
        v.push(r);
        assert!(v.len() < 64, "rows end");
    }
}

fn text(b: &[u8]) -> &str {
    core::str::from_utf8(&b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())]).unwrap()
}

fn fnv(b: &[u8]) -> u32 {
    b.iter().fold(0x811c_9dc5u32, |h, &x| (h ^ u32::from(x)).wrapping_mul(0x0100_0193))
}

/// Pixel 0: the topic's value; pixel 1: its age (seconds, clamped to 1).
const FOLLOW: &str = r#"
uniform float level : 0.0 .. 1.0 topic "show/level" = 0.25;
uniform float age : 0.0 .. 1000000.0 topic "show/level" age = 0.0;
vec3 shade(Led led) {
  float v = level;
  if (led.pos.x > 0.5) { v = min(age, 1.0); }
  return vec3(v, v, v);
}
"#;

#[test]
fn set_topic_and_the_member_records() {
    lm_player_init(16);
    unsafe { lm_drv_set_host(&HOST) };
    let fxb = ledmapper_fx_compiler::compile(FOLLOW).expect("compiles").fxb;
    // SubmitEffect{effect_id=1, fxb=2, activate=3}, hand-encoded: the generated
    // SubmitEffect.fxb keeps the 64 B default cap (the firmware walks it zero-copy).
    let mut body = len_field(1, b"follow");
    body.extend(len_field(2, &fxb));
    body.extend([3 << 3, 1]);
    let mut submit = vec![0xaa, 0x01]; // ClientMessage.submit_effect = 21, LEN
    submit.extend(len_field(0, &body).split_off(1));
    assert!(matches!(handle_raw(&submit).1, Some(SMsg::ResultReady(_))));

    // Nothing set yet: the UI value, and an age that says "none".
    let v = read(5_000_000);
    assert!((v[0] - 0.25).abs() < 0.01 && v[1] > 0.99, "{v:?}");

    // set_topic: no reply; the subscribed uniform follows; its age runs from now.
    assert_eq!(set_topic("show/level", &[0.75], None), 0);
    let v = read(5_000_000);
    assert!((v[0] - 0.75).abs() < 0.01 && v[1] < 0.01, "set: {v:?}");
    let v = read(5_500_000);
    assert!((v[1] - 0.5).abs() < 0.01, "ages: {v:?}");
    // A bad name, a NaN or a value with no topic is refused or dropped: nothing changes.
    assert_eq!(set_topic("Show/Level", &[0.1], None), 0);
    assert_eq!(set_topic("show/level", &[f32::NAN], None), 0);
    assert_eq!(set_topic("nobody/listens", &[0.1], None), 0);
    assert!((read(5_500_000)[0] - 0.75).abs() < 0.01);

    // The publication settings: none until set_topic{publish}; a prefix longer than 11 bytes
    // (or not a topic name) is refused whole.
    let (mut hz, mut mesh, mut pre, mut pn) = (0u32, false, [0u8; 11], 0u8);
    assert_eq!(unsafe { lm_topic_pub(&mut hz, &mut mesh, pre.as_mut_ptr(), &mut pn) }, 0);
    set_topic("", &[], Some((5, true, "much/too/lo/")));
    assert_eq!(unsafe { lm_topic_pub(&mut hz, &mut mesh, pre.as_mut_ptr(), &mut pn) }, 0);
    set_topic("", &[], Some((80, true, "rock/")));
    let gen = unsafe { lm_topic_pub(&mut hz, &mut mesh, pre.as_mut_ptr(), &mut pn) };
    assert_eq!((gen, hz, mesh, &pre[..pn as usize]), (1, 50, true, &b"rock/"[..]), "capped at 50 Hz");

    // What main.cpp stores and gives back at the next start: the same settings, a new
    // generation. A cut-short or foreign record changes nothing.
    let mut rec = [0u8; 14];
    let n = unsafe { lm_topic_pub_record(rec.as_mut_ptr(), rec.len()) };
    assert_eq!(&rec[..n], b"\x01\x32\x01rock/");
    assert_eq!(unsafe { lm_topic_pub_record(rec.as_mut_ptr(), n - 1) }, 0, "no room: nothing");
    set_topic("", &[], Some((20, false, "")));
    let mut plain = [0u8; 14];
    assert_eq!(unsafe { lm_topic_pub_record(plain.as_mut_ptr(), plain.len()) }, 3);
    for bad in [&rec[..2], &b"\x02\x32\x01rock/"[..], b"\x01\x33\x01rock/", b"\x01\x32\x02rock/", b"\x01\x32\x01Rock/", b"\x01\x32\x01much/too/lo/"] {
        assert!(!unsafe { lm_topic_pub_restore(bad.as_ptr(), bad.len()) }, "{bad:?}");
    }
    assert_eq!(unsafe { lm_topic_pub(&mut hz, &mut mesh, pre.as_mut_ptr(), &mut pn) }, 2);
    assert_eq!((hz, mesh, pn), (20, false, 0));
    assert!(unsafe { lm_topic_pub_restore(rec.as_ptr(), n) });
    assert_eq!(lm_topic_pub_gen(), 3);
    assert_eq!(unsafe { lm_topic_pub(&mut hz, &mut mesh, pre.as_mut_ptr(), &mut pn) }, 3);
    assert_eq!((hz, mesh, &pre[..pn as usize]), (50, true, &b"rock/"[..]));

    // A driver the agent named, publishing a topic.
    let drv = ledmapper_fx_compiler::compile("export float spin : topic \"rock/spin\";\nvoid poll() { spin = 1.0; }\n")
        .expect("driver compiles")
        .fxb;
    let mut d = pb::SubmitDriver { r#poll_interval_ms: 50, r#name: "rock-spin".try_into().unwrap(), ..Default::default() };
    d.r#fxb.extend_from_slice(&drv).unwrap();
    let r = handle(CMsg::SubmitDriver(d)).1;
    assert!(matches!(r, Some(SMsg::DriverState(_))), "submit_driver -> {r:?}");
    // A driver change keeps the subscription's value (it used to wipe it).
    assert!((read(5_500_000)[0] - 0.75).abs() < 0.01, "kept across the driver load");

    let r = rows();
    assert_eq!(r.len(), 6, "ident, version, deck A, driver, the (empty) schedule, one subscription");
    // IDENT: the C++'s caps (mesh) plus the player's (driver, decks, topics); no IMU here.
    assert_eq!(r[0][0], mr::K_IDENT);
    assert_eq!(r[0][1], mr::CAP_MESH | mr::CAP_DRIVER | mr::CAP_DECKS | mr::CAP_TOPICS);
    assert_eq!(u16::from_le_bytes([r[0][2], r[0][3]]), 120);
    assert_eq!(u32::from_le_bytes([r[0][4], r[0][5], r[0][6], r[0][7]]), 0xabcd);
    assert_eq!(text(&r[0][8..]), "Lamp");
    assert_eq!((r[1][0], text(&r[1][4..])), (mr::K_VERSION, "1.20.0-test"));
    // Deck A runs "follow"; deck B has nothing (no row).
    assert_eq!(&r[2][..3], &[mr::K_PROGRAM, mr::SLOT_DECK_A, 1]);
    assert_eq!(text(&r[2][8..]), "follow");
    // The driver: its name and the FNV-1a of its program (what a mesh share answers).
    assert_eq!(&r[3][..2], &[mr::K_PROGRAM, mr::SLOT_DRIVER]);
    assert_eq!(u32::from_le_bytes([r[3][4], r[3][5], r[3][6], r[3][7]]), fnv(&drv));
    assert_eq!(text(&r[3][8..]), "rock-spin");
    // The subscription: deck A binds it (bit 4), set by a control (origin 0xffff), 0.5 s old.
    assert_eq!(&r[4][..5], &[mr::K_RULES, 0, 0, 0, 0], "an empty schedule says so");
    let s = &r[5];
    assert_eq!(&s[..4], &[mr::K_TOPIC, mr::ROLE_SUBSCRIBED, 1, 0x10]);
    assert_eq!(u16::from_le_bytes([s[4], s[5]]), 0xffff);
    assert_eq!(u32::from_le_bytes([s[8], s[9], s[10], s[11]]), 500);
    assert_eq!((s[16], &s[17..27]), (10, &b"show/level"[..]));

    // Nine rules: two rows of (id, fingerprint), in between; the rest stays as it was.
    let sub = r[5];
    let file: Vec<u8> = (1..=9u8).flat_map(|id| [&[0x0a, 4, 0x08, id, 0x28, 60][..]].concat()).collect();
    assert_eq!(unsafe { lm_sched_boot(file.as_ptr(), file.len(), core::ptr::null(), 0) }, 9);
    let r = rows();
    assert_eq!(r.len(), 7);
    assert_eq!((&r[4][..5], &r[5][..5]), (&[mr::K_RULES, 7, 9, 0, 1][..], &[mr::K_RULES, 2, 9, 0, 8][..]));
    let sums: Vec<u32> =
        r[4..6].iter().flat_map(|r| r[4..].chunks_exact(5)).filter(|e| e[0] != 0).map(|e| u32::from_le_bytes([e[1], e[2], e[3], e[4]])).collect();
    assert_eq!(sums.len(), 9);
    assert_eq!(sums[2], fnv(&[0x08, 3, 0x28, 60]), "the rule message's FNV-1a");
    assert_eq!(r[6], sub);
}
