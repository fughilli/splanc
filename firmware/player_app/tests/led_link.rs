//! LED groups linking through the C ABI (docs/design/led-groups.md §3.7, §10.4 PR-3):
//! submit_module (ok, bad_module, stale_module, module_too_large), a loaded deck relinked
//! live by a module upload, a load linking from the store, new groups leaving the lanes
//! rendering (STALE) until a module for them arrives, list_effects' link fields,
//! SECTION_LINK, the 12-module LRU store, deck B's lane reservation, a missing group, a
//! "reboot" (map, groups, effect replayed) linking from the store, and the memo cache
//! still bound behind the lanes.
//!
//! ONE #[test]: the FFI state is process-global (as on the device).

use ledmapper_fx_compiler::groups::{encode_groups, groups_from_json, groups_hash, Groups};
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_fx_led_cache_words, lm_fx_shade, lm_fx_update, lm_gm_check, lm_gm_deck_link, lm_gm_last_code,
    lm_gm_stored_count, lm_groups_hash, lm_map_kept_fixture, lm_map_led, lm_player_handle, lm_player_init, lm_player_replay, GmLru,
    FEATURES, GM_KEEP,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

const LEDS: usize = 60;
const MAP_ID: &str = "m-link";

const EFFECT: &str = r#"
vec3 shade(Led led) {
  if (in_group("tips")) { return vec3(1.0, group_t("tips.tip1"), 0.0); }
  return vec3(0.0, 0.0, 1.0);
}
"#;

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

fn replay(frame: &[u8]) {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_replay(frame.as_ptr(), frame.len(), 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0);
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
const STALE: u32 = 4;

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

fn list_effects() -> Vec<pb::StoredEffect> {
    match handle(&encode(CMsg::ListEffects(pb::ListEffects::default()))) {
        SMsg::EffectList(l) => l.r#effects.iter().cloned().collect(),
        other => panic!("effect_list expected, got {other:?}"),
    }
}

/// GetFxSnapshot{section = LINK(10), deck = 0}: the region bytes.
fn snapshot_link() -> Vec<u8> {
    let frame = len_field(81, &[1 << 3, 10, 2 << 3, 0, 4 << 3, 0x80, 0x08]);
    let raw = handle_raw(&frame);
    // ServerMessage{ fx_debug(50) { chunk { section, deck, total, offset, data(5), ... } } }:
    // find the data field by walking the inner chunk.
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&raw).unwrap();
    match reply.r#msg {
        Some(SMsg::FxDebug(d)) => match d.r#reply {
            Some(pb::FxDebugReply_::Reply::Chunk(c)) => c.r#data.to_vec(),
            other => panic!("snapshot chunk expected, got {other:?}"),
        },
        other => panic!("fx_debug expected, got {other:?}"),
    }
}

#[test]
fn group_modules_link_store_and_relink() {
    assert!(FEATURES.contains(&"fx_link") && FEATURES.contains(&"led_groups"));
    lm_player_init(LEDS as u32);
    assert!(matches!(handle(&map_frame()), SMsg::ResultReady(_)));
    let g1 = groups("[10,10]");
    ok(handle(&groups_frame(&g1)));
    let gh1 = unsafe { lm_groups_hash() };
    assert_eq!(gh1, groups_hash(&g1), "the device hashes the body the host encoded");

    let core = compile(EFFECT);
    let m1 = module(&core, &g1);
    assert!(!m1.fxm.is_empty() && m1.missing.is_empty(), "{:?}", m1.warnings);

    // An effect loaded before its module: every slot at its default (all blue).
    ok(handle(&effect_frame("grp", &core, 0)));
    let l = link(0);
    assert_eq!(l[0], NO_MODULE);
    assert_eq!(l[1], m1.import_hash);
    all_blue(&render(0));

    // The module arrives: the running deck relinks between two frames.
    assert_eq!(ok(handle(&module_frame(&m1.fxm))), format!("fxm:{:08x}", m1.import_hash));
    assert_eq!(unsafe { lm_gm_last_code() }, 0);
    let l = link(0);
    assert_eq!(l[0], OK);
    assert_eq!(l[2], m1.module_hash);
    assert!(l[3] > 0 && l[4] == 2 && l[5] == 0, "two lanes, nothing live: {l:?}");
    assert_groups(&render(1), tips(10..20), 10..20);
    assert_eq!(unsafe { lm_gm_stored_count() }, 1);

    // list_effects reports the link; SECTION_LINK is the region (2 slots, state OK).
    let e = list_effects();
    assert_eq!(e.len(), 1);
    assert_eq!(e[0].r#import_hash, m1.import_hash);
    assert_eq!(e[0].r#module_hash, m1.module_hash);
    assert_eq!(e[0].r#link.0, OK as i32);
    let region = snapshot_link();
    assert_eq!(region.len(), l[3] as usize);
    assert_eq!((region[0], region[1]), (2, OK as u8));

    // A reload links from the store.
    ok(handle(&effect_frame("grp", &core, 0)));
    assert_eq!(link(0)[0], OK);
    assert_groups(&render(2), tips(10..20), 10..20);

    // Refusals: built for other groups, not a module, over the effect cap.
    let other = groups("[11,9]");
    let stale = module(&core, &other);
    assert_eq!(err_code(handle(&module_frame(&stale.fxm))), "stale_module");
    assert_eq!(unsafe { lm_gm_last_code() }, 0xb020);
    assert_eq!(err_code(handle(&module_frame(b"FXM1 not really"))), "bad_module");
    assert_eq!(unsafe { lm_gm_last_code() }, 0xb021);
    let big = vec![0u8; 4097];
    assert_eq!(err_code(handle(&module_frame(&big))), "module_too_large");
    assert_eq!(unsafe { lm_gm_last_code() }, 0xb022);
    let f = module_frame(&m1.fxm);
    assert_eq!(unsafe { lm_gm_check(f.as_ptr(), f.len()) }, 0);
    let f = module_frame(b"nope");
    assert_eq!(unsafe { lm_gm_check(f.as_ptr(), f.len()) }, 0xb021);
    // The deck kept its link through the refusals.
    assert_eq!(link(0)[0], OK);

    // New groups: the modules go, the lanes keep rendering (STALE) ...
    let g2 = groups("[12,3]");
    ok(handle(&groups_frame(&g2)));
    assert_eq!(unsafe { lm_gm_stored_count() }, 0);
    assert_eq!(link(0)[0], STALE);
    assert_eq!(list_effects()[0].r#link.0, STALE as i32);
    assert_groups(&render(3), tips(10..20), 10..20);
    // ... the old module is stale now ...
    assert_eq!(err_code(handle(&module_frame(&m1.fxm))), "stale_module");
    // ... and the new one relinks live.
    let m2 = module(&core, &g2);
    ok(handle(&module_frame(&m2.fxm)));
    assert_eq!(link(0)[0], OK);
    assert_groups(&render(4), tips(12..15), 12..15);

    // The stored map sent again (#1453): the groups, the modules and the deck's link all
    // stay, and the effect keeps rendering by its groups across the re-upload.
    let stored = unsafe { lm_gm_stored_count() };
    assert_eq!(ok(handle(&map_frame())), MAP_ID);
    assert!(unsafe { lm_map_kept_fixture() });
    assert_eq!(unsafe { lm_groups_hash() }, groups_hash(&g2));
    assert_eq!(unsafe { lm_gm_stored_count() }, stored);
    assert_eq!(link(0)[0], OK);
    assert_groups(&render(5), tips(12..15), 12..15);

    // A missing group: nothing resolves, so there is no module to send; all blue.
    let nope = compile("vec3 shade(Led led) { if (in_group(\"nope\")) { return vec3(1.0, 0.0, 0.0); } return vec3(0.0, 0.0, 1.0); }");
    let mn = module(&nope, &g2);
    assert!(mn.fxm.is_empty() && mn.missing == vec!["nope".to_string()]);
    ok(handle(&effect_frame("nope", &nope, 0)));
    assert_eq!(link(0)[0], NO_MODULE);
    all_blue(&render(6));

    // Deck B reserves lanes beside deck A's buffers and links too.
    ok(handle(&effect_frame("grp", &core, 0)));
    ok(handle(&effect_frame("grp-b", &core, 1)));
    assert_eq!(link(1)[0], OK);
    assert_eq!(link(0)[0], OK, "deck A kept (or moved) its region when B took the back");
    assert_groups(&render(7), tips(12..15), 12..15);
    // Clearing B hands the arena back; A's region stays bound.
    let clear_b = len_field(21, &[4 << 3, 1, 5 << 3, 1]);
    let _ = handle(&clear_b);

    // A memoized effect keeps its memo cache behind the lanes.
    let memo = compile(
        "vec3 shade(Led led) { float a = atan(led.pos.x, led.pos.z + 0.5); \
         if (in_group(\"tips\")) { return vec3(1.0, fract(a), 0.0); } return vec3(0.0, fract(a), 1.0); }",
    );
    let mm = module(&memo, &g2);
    ok(handle(&module_frame(&mm.fxm)));
    ok(handle(&effect_frame("memo", &memo, 0)));
    assert_eq!(link(0)[0], OK);
    let _ = render(8);
    assert!(unsafe { lm_fx_led_cache_words(0) } > 0, "the memo cache still binds after the lanes");

    // "Reboot": the store survives; map, groups and the effect replay; it links from it.
    lm_player_init(LEDS as u32);
    replay(&map_frame());
    replay(&groups_frame(&g2));
    replay(&effect_frame("grp", &core, 0));
    assert_eq!(link(0)[0], OK, "the boot load linked from the store");
    assert_groups(&render(9), tips(12..15), 12..15);

    // The store keeps 12 modules, evicting the least recently bound.
    let mut cores = Vec::new();
    for k in 0..GM_KEEP + 1 {
        let src = format!(
            "vec3 shade(Led led) {{ if (in_group(\"tips.tip{}\")) {{ return vec3(1.0, 0.0, 0.0); }} return vec3(0.0, 0.0, {}.0 / 16.0); }}",
            1 + k % 2,
            k
        );
        let c = compile(&src);
        // Distinct import tables need distinct symbols: the k-th also asks for group_t(core).
        let c = if k >= 2 {
            compile(&src.replace("return vec3(1.0, 0.0, 0.0);", &format!("return vec3(1.0, group_t(\"core\") * {k}.0, 0.0);")))
        } else {
            c
        };
        cores.push(c);
    }
    let mut hashes = Vec::new();
    for c in &cores {
        let m = module(c, &g2);
        hashes.push(m.import_hash);
        ok(handle(&module_frame(&m.fxm)));
    }
    hashes.sort();
    hashes.dedup();
    assert!(hashes.len() >= 3, "distinct cores: {}", hashes.len());
    assert!(unsafe { lm_gm_stored_count() } as usize <= GM_KEEP);
}

#[test]
fn lru_evicts_the_least_recently_bound() {
    let mut l = GmLru::new();
    for h in 1..=GM_KEEP as u32 {
        assert_eq!(l.store(h).1, None);
    }
    assert_eq!(l.len(), GM_KEEP);
    l.touch(1); // bound again: most recent
    assert_eq!(l.store(100).1, Some(2), "2 is now the least recently bound");
    assert_eq!(l.store(100).1, None, "re-storing a held module evicts nothing");
    assert!(l.find(1).is_some() && l.find(2).is_none());
    // Boot seeding past the cap hands back the hash to delete.
    let mut s = GmLru::new();
    for h in 1..=GM_KEEP as u32 {
        assert_eq!(s.seed(h), None);
    }
    assert!(s.seed(99).is_some());
    s.clear();
    assert!(s.is_empty());
}
