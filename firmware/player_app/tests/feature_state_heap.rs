//! Feature state on the heap only while the feature is in use (ram.rs): the topic mailbox
//! exists while a loaded effect reads a topic from the mesh, the scene state while a scene is
//! stored, shown or cued. A lamp using neither holds neither, so their static RAM is MESH ON's
//! (a C6 at 580+580 LEDs could not find MESH ON's block after they were added as statics).
//! Without room the feature refuses cleanly: topic values are dropped and counted, a store or
//! cue answers busy and the scenes file stays as it was.
//!
//! Own binary: the player, the pool and the scenes are process-global.

use ledmapper_player_ffi::scene_ffi::{lm_scene_boot, lm_scene_handle, lm_scene_take_no_room, lm_scene_test_has_state, lm_scene_test_reset};
use ledmapper_player_ffi::{lm_fx_load, lm_fx_set_active, lm_player_init, lm_ram_test_refuse, lm_topic_mb_stats, lm_topic_post, lm_topic_reads};
use ledmapper_schedule::scenes::{self, Entry, FILE_CAP, MAX_NODES};
use ledmapper_schedule::Writer;
use ledmapper_pb::ledmapper_::v1_ as pb;
use micropb::MessageDecode;

const READER: &str = r#"
uniform float spin : 0.0 .. 1.0 topic "rock/spin" = 0.125;
vec3 shade(Led led) { return vec3(spin); }
"#;
const PLAIN: &str = r#"
vec3 shade(Led led) { return vec3(0.5); }
"#;

fn load(src: &str) {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    assert!(unsafe { lm_fx_load(fxb.as_ptr(), fxb.len()) });
    unsafe { lm_fx_set_active(true) };
}

fn post() {
    let v = [0.5f32];
    assert!(unsafe { lm_topic_post(b"rock/spin".as_ptr(), 9, v.as_ptr(), 1, 0x3170, 1_000) });
}

fn stats() -> (u32, u32) {
    let (mut posted, mut full) = (0u32, 0u32);
    unsafe { lm_topic_mb_stats(&mut posted, &mut full) };
    (posted, full)
}

fn varint(v: &mut Vec<u8>, mut n: u64) {
    while n >= 0x80 {
        v.push((n as u8) | 0x80);
        n >>= 7;
    }
    v.push(n as u8);
}

fn len_field(f: u32, b: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    varint(&mut v, u64::from((f << 3) | 2));
    varint(&mut v, b.len() as u64);
    v.extend_from_slice(b);
    v
}

fn scene_body(id: &str) -> Vec<u8> {
    let e = Entry { lamp_set: 0, nodes: [0u16; MAX_NODES], n_nodes: 0, effect_id: b"warm", transition_ms: 500, brightness: 0.8 };
    let mut b = [0u8; 512];
    let mut w = Writer::new(&mut b);
    scenes::write_scene(&mut w, id.as_bytes(), b"", &[e]);
    let n = w.written();
    b[..n].to_vec()
}

/// A scene arm against `file`: (the new file if it changed, the reply's result).
fn scene(frame: &[u8], file: &[u8]) -> (Option<Vec<u8>>, pb::SceneResult) {
    let mut next = vec![0u8; FILE_CAP];
    let mut nlen = 0usize;
    let mut out = vec![0u8; 2048];
    let n = unsafe {
        lm_scene_handle(frame.as_ptr(), frame.len(), file.as_ptr(), file.len(), next.as_mut_ptr(), next.len(), &mut nlen, 0, out.as_mut_ptr(), out.len())
    };
    assert!(n > 0);
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(&out[..n as usize]).expect("reply decodes");
    let Some(pb::ServerMessage_::Msg::SceneState(st)) = reply.r#msg else { panic!("scene_state expected") };
    ((nlen != usize::MAX).then(|| next[..nlen].to_vec()), st.r#result)
}

#[test]
fn feature_state_lives_on_the_heap_only_while_used_and_refuses_cleanly_without_room() {
    lm_player_init(16);

    // -- the topic mailbox --
    // No effect reads a topic: no mailbox; a post is taken (true) and dropped, not counted.
    load(PLAIN);
    assert_eq!(lm_topic_reads(), 0);
    post();
    assert_eq!(stats(), (0, 0), "no reader, no mailbox");
    // A reader loads, with no room for the mailbox: its values are dropped and counted.
    unsafe { lm_ram_test_refuse(1) };
    load(READER);
    unsafe { lm_ram_test_refuse(0) };
    assert_eq!(lm_topic_reads(), 1);
    post();
    assert_eq!(stats(), (0, 1), "no room: dropped, counted full");
    // Loaded again with room: the mailbox takes the value.
    load(READER);
    post();
    assert_eq!(stats(), (1, 1), "the mailbox exists");
    // The reader goes: the mailbox is freed, values are dropped uncounted again.
    load(PLAIN);
    post();
    assert_eq!(stats(), (1, 1), "freed with its last reader");

    // -- the scene state --
    unsafe { lm_scene_test_reset() };
    assert!(!unsafe { lm_scene_test_has_state() }, "a lamp with no scenes holds none");
    // A boot without scenes makes none.
    assert!(unsafe { lm_scene_boot(core::ptr::null(), 0) });
    assert!(!unsafe { lm_scene_test_has_state() });
    // get_scenes on an empty file: answered, nothing made.
    let (nf, r) = scene(&len_field(173, &[]), &[]);
    assert_eq!((nf, r), (None, pb::SceneResult::SceneOk));
    assert!(!unsafe { lm_scene_test_has_state() });
    // A store with no room: busy (6), the file unchanged, the size noted for main.cpp's line.
    let store = len_field(172, &len_field(1, &scene_body("calm")));
    unsafe { lm_ram_test_refuse(1) };
    let (nf, r) = scene(&store, &[]);
    unsafe { lm_ram_test_refuse(0) };
    assert_eq!((nf.is_none(), r), (true, pb::SceneResult::SceneBusy), "refused, busy");
    assert!(unsafe { lm_scene_take_no_room() } > 0 && unsafe { lm_scene_take_no_room() } == 0);
    assert!(!unsafe { lm_scene_test_has_state() });
    // With room: stored, the state exists.
    let (nf, r) = scene(&store, &[]);
    let file = nf.expect("stored");
    assert_eq!(r, pb::SceneResult::SceneOk);
    assert!(unsafe { lm_scene_test_has_state() });
    // A boot from that file with no room: false (main.cpp logs it); with room: true.
    unsafe { lm_scene_test_reset() };
    unsafe { lm_ram_test_refuse(1) };
    assert!(!unsafe { lm_scene_boot(file.as_ptr(), file.len()) }, "no room at boot");
    unsafe { lm_ram_test_refuse(0) };
    assert!(!unsafe { lm_scene_test_has_state() });
    assert!(unsafe { lm_scene_boot(file.as_ptr(), file.len()) });
    assert!(unsafe { lm_scene_test_has_state() });
    // The last scene deleted, none shown or cued: the state is freed.
    let del = len_field(172, &len_field(2, b"calm"));
    let (nf, r) = scene(&del, &file);
    assert_eq!(r, pb::SceneResult::SceneOk);
    assert!(scenes::bodies(&nf.expect("deleted")).next().is_none());
    assert!(!unsafe { lm_scene_test_has_state() }, "freed with the last scene");
}
