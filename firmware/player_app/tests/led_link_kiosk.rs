//! A kiosk visitor's effect uses the lamp's LED groups read-only (D-832): on a locked
//! connection submit_module is allowed, links the loaded deck, and is never kept (no store
//! entry, nothing evicted, so a reload has no module); submit_groups stays refused; a stale
//! module is still refused.
//!
//! ONE #[test]: the FFI state is process-global (as on the device).

use std::cell::Cell;

use ledmapper_fx_compiler::groups::{encode_groups, groups_from_json, groups_hash, Groups};
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::kiosk_ffi::{
    classify, encode as encode_kiosk, lm_kiosk_enabled, lm_kiosk_gate, lm_kiosk_seed, Class, DEFAULT_CONFIG,
    SRC_BLE,
};
use ledmapper_player_ffi::{
    lm_fx_shade, lm_fx_update, lm_gm_deck_link, lm_gm_stored_count, lm_map_led, lm_player_handle, lm_player_init,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

const LEDS: usize = 60;
const MAP_ID: &str = "m-kiosk-link";

/// The owner's effect and a visitor's: both read the "tips" groups.
const OWNER: &str = r#"
vec3 shade(Led led) {
  if (in_group("tips")) { return vec3(1.0, group_t("tips.tip1"), 0.0); }
  return vec3(0.0, 0.0, 1.0);
}
"#;
const VISITOR: &str = r#"
vec3 shade(Led led) {
  if (in_group("tips")) { return vec3(1.0, group_t("tips.tip1"), 0.0); }
  if (in_group("core")) { return vec3(0.0, 0.0, 1.0); }
  return vec3(0.0, 0.0, 1.0);
}
"#;

thread_local! {
    /// The connection the next frame comes in on (the transport's `src`).
    static SRC: Cell<u8> = const { Cell::new(0) };
}

fn src() -> u8 {
    SRC.with(|s| s.get())
}

fn groups(tip1: &str) -> Groups {
    groups_from_json(&format!(
        r#"{{"map_id":"{MAP_ID}","groups":[
            {{"path":"tips.tip1","ranges":{tip1}}},
            {{"path":"tips.tip2","ranges":[40,5]}},
            {{"path":"core","ranges":[0,10,20,20,45,15]}}]}}"#
    ))
    .unwrap()
}

fn varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(f: u32, b: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    varint(((f << 3) | 2) as u64, &mut v);
    varint(b.len() as u64, &mut v);
    v.extend_from_slice(b);
    v
}

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 131072>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn handle_raw(frame: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; 4096];
    let g = unsafe { lm_kiosk_gate(src(), frame.as_ptr(), frame.len(), 1000, out.as_mut_ptr(), out.len()) };
    assert!(g >= 0);
    if g > 0 {
        out.truncate(g as usize);
        return out;
    }
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 1000, 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "handle returned {n}");
    out.truncate(n as usize);
    out
}

fn handle(frame: &[u8]) -> SMsg {
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&handle_raw(frame)).expect("reply decodes");
    reply.r#msg.expect("reply has an arm")
}

fn ok(m: SMsg) -> String {
    match m {
        SMsg::ResultReady(r) => r.r#map_id.as_str().to_string(),
        other => panic!("result_ready expected, got {other:?}"),
    }
}

fn err_code(m: SMsg) -> String {
    match m {
        SMsg::Error(e) => e.r#code.as_str().to_string(),
        other => panic!("error expected, got {other:?}"),
    }
}

fn map_frame() -> Vec<u8> {
    let mut map = Box::new(pb::OutputMap::default());
    map.r#map_id = MAP_ID.parse().unwrap();
    map.r#led_count = LEDS as i32;
    for i in 0..LEDS {
        let mut led = pb::LedEntry { r#id: i as i32, ..Default::default() };
        led.r#xyz.extend_from_slice(&[i as f64 * 0.01, 0.0, 0.0]).unwrap();
        map.r#leds.push(led).unwrap();
    }
    let mut submit = pb::SubmitMap::default();
    submit.set_map(*map);
    encode(CMsg::SubmitMap(submit))
}

/// ClientMessage{ submit_groups(143) { groups(1) = body } }.
fn groups_frame(g: &Groups) -> Vec<u8> {
    len_field(143, &len_field(1, &encode_groups(g)))
}

/// ClientMessage{ submit_module(144) { fxm(1) } }.
fn module_frame(fxm: &[u8]) -> Vec<u8> {
    len_field(144, &len_field(1, fxm))
}

/// ClientMessage{ submit_effect(21) { effect_id, fxb, activate, deck } }.
fn effect_frame(id: &str, fxb: &[u8], deck: u32) -> Vec<u8> {
    let mut body = len_field(1, id.as_bytes());
    body.extend(len_field(2, fxb));
    body.extend([3 << 3, 1, 4 << 3, deck as u8]);
    len_field(21, &body)
}

fn compile(src: &str) -> Vec<u8> {
    ledmapper_fx_compiler::compile(src).unwrap_or_else(|e| panic!("compile: {e:?}")).fxb
}

fn module(core: &[u8], g: &Groups) -> ledmapper_fx_compiler::link::ModuleOut {
    ledmapper_fx_compiler::link::group_module(core, Some(g), LEDS as u32, groups_hash(g), 4096).unwrap()
}

/// (state, import hash, module hash, region bytes, lanes, live) of deck `d`.
fn link(d: u32) -> [u32; 6] {
    let mut v = [0u32; 6];
    assert!(unsafe { lm_gm_deck_link(d, v.as_mut_ptr()) }, "deck {d} loaded");
    v
}

const OK: u32 = 1;
const NO_MODULE: u32 = 2;

/// One frame, every LED's rgb (deck A, no crossfade).
fn render(frame: u32) -> Vec<[u8; 3]> {
    unsafe {
        assert!(lm_fx_update(frame as f32 * 0.033, 0.033, frame, LEDS as u32));
        (0..LEDS)
            .map(|i| {
                let (mut id, mut xyz, mut rgb) = (0u32, [0f32; 3], [0u8; 3]);
                assert!(lm_map_led(i as u32, &mut id, xyz.as_mut_ptr()));
                assert!(lm_fx_shade(i as u32, xyz[0], xyz[1], xyz[2], rgb.as_mut_ptr()));
                rgb
            })
            .collect()
    }
}

fn tips(tip1: std::ops::Range<usize>) -> impl Fn(usize) -> bool {
    move |i| tip1.contains(&i) || (40..45).contains(&i)
}

/// Tips red (green rising across tip1), the rest blue.
fn assert_groups(px: &[[u8; 3]], is_tip: impl Fn(usize) -> bool, tip1: std::ops::Range<usize>) {
    for (i, c) in px.iter().enumerate() {
        if is_tip(i) {
            assert!(c[0] > 200 && c[2] < 20, "LED {i} should be red: {c:?}");
        } else {
            assert!(c[2] > 200 && c[0] < 20, "LED {i} should be blue: {c:?}");
        }
    }
    let g: Vec<u8> = tip1.clone().map(|i| px[i][1]).collect();
    assert_eq!(g[0], 0, "tip1 starts at green 0: {g:?}");
    assert!(*g.last().unwrap() > 240, "tip1 ends at full green: {g:?}");
    assert!(g.windows(2).all(|w| w[0] <= w[1]), "green rises across tip1: {g:?}");
}

fn all_blue(px: &[[u8; 3]]) {
    for (i, c) in px.iter().enumerate() {
        assert!(c[2] > 200 && c[0] < 20, "LED {i} should be blue (empty groups): {c:?}");
    }
}


#[test]
fn kiosk_visitor_uses_groups_read_only() {
    // The gate's classes: a visitor may send a module (it only links), never groups.
    assert_eq!(classify(144, &[]), Class::Play);
    assert_eq!(classify(143, &[]), Class::Refuse);

    lm_player_init(LEDS as u32);
    assert!(matches!(handle(&map_frame()), SMsg::ResultReady(_)));
    let g1 = groups("[10,10]");
    ok(handle(&groups_frame(&g1)));
    // The owner's effect and module: kept in the store.
    let owner = compile(OWNER);
    let mo = module(&owner, &g1);
    ok(handle(&effect_frame("owner", &owner, 0)));
    ok(handle(&module_frame(&mo.fxm)));
    assert_eq!(link(0)[0], OK);
    assert_eq!(unsafe { lm_gm_stored_count() }, 1);

    // The kiosk goes on: a visitor's connection (BLE) is locked.
    let mut c = DEFAULT_CONFIG;
    c.enabled = true;
    // An enabled kiosk keeps a secret (the owner unlocks with it; a visitor has none).
    c.secret[..4].copy_from_slice(b"s3cr");
    c.secret_len = 4;
    let rec = encode_kiosk(&c);
    unsafe { lm_kiosk_seed(rec.as_ptr(), rec.len()) }; // true only with an attract show
    assert!(unsafe { lm_kiosk_enabled() });
    SRC.with(|s| s.set(SRC_BLE));

    // The visitor's effect loads with no module (its core is not in the store) ...
    let visitor = compile(VISITOR);
    let mv = module(&visitor, &g1);
    assert!(!mv.fxm.is_empty() && mv.import_hash != mo.import_hash);
    ok(handle(&effect_frame("kiosk_scratch", &visitor, 0)));
    assert_eq!(link(0)[0], NO_MODULE);
    all_blue(&render(0));
    // ... its module links the running deck to the lamp's groups ...
    assert_eq!(ok(handle(&module_frame(&mv.fxm))), format!("fxm:{:08x}", mv.import_hash));
    assert_eq!(link(0)[0], OK);
    assert_groups(&render(1), tips(10..20), 10..20);
    // ... and is never kept: the owner's module is still the only one stored.
    assert_eq!(unsafe { lm_gm_stored_count() }, 1);
    ok(handle(&effect_frame("kiosk_scratch", &visitor, 0)));
    assert_eq!(link(0)[0], NO_MODULE, "a reload finds no module: nothing was kept");

    // Read-only: the visitor can't change the groups, and a module for other groups is
    // still refused.
    assert_eq!(err_code(handle(&groups_frame(&groups("[11,9]")))), "kiosk_locked");
    let stale = module(&visitor, &groups("[11,9]"));
    assert_eq!(err_code(handle(&module_frame(&stale.fxm))), "stale_module");

    // The owner's effect still links from the store.
    ok(handle(&effect_frame("owner", &owner, 0)));
    assert_eq!(link(0)[0], OK);
}
