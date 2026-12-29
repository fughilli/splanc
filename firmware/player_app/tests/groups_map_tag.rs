//! A stored groups.pb loads only onto the map it was stored with (#2177): main.cpp appends
//! that map's position hash (lm_groups_map_tag), so a power cut between a new map's commit
//! and its groups' drop never runs the new map with the old map's groups, even with the
//! same map_id. A groups.pb without the tag (firmware 1.19.5, or an app's frame) belongs to
//! the stored map. After a failed save, the old map comes back with its groups. Which
//! drops run at all (only once the new map is committed) is fs_write_queue_test's. Own
//! binary: the FFI state is process-global.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_groups_hash, lm_groups_map_mismatch, lm_groups_map_tag, lm_groups_stored, lm_player_handle, lm_player_init,
    lm_player_replay,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

fn encode(msg: CMsg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 131072>::new());
    env.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(tag: u8, payload: &[u8], out: &mut Vec<u8>) {
    out.push(tag);
    varint(payload.len() as u64, out);
    out.extend_from_slice(payload);
}

/// ClientMessage{ submit_groups(143) { groups(1) = body | clear(2) } }.
fn groups_frame(body: Option<&[u8]>, clear: bool) -> Vec<u8> {
    let mut inner = Vec::new();
    if let Some(b) = body {
        len_field(0x0a, b, &mut inner);
    }
    if clear {
        inner.extend_from_slice(&[0x10, 0x01]);
    }
    let mut f = Vec::new();
    varint((143 << 3) | 2, &mut f);
    varint(inner.len() as u64, &mut f);
    f.extend_from_slice(&inner);
    f
}

/// A `LedGroups` body: map id + groups of (path, flat ranges).
fn body(map_id: &str, groups: &[(&str, &[u32])]) -> Vec<u8> {
    let mut b = Vec::new();
    len_field(0x0a, map_id.as_bytes(), &mut b);
    for (path, ranges) in groups {
        let mut g = Vec::new();
        len_field(0x0a, path.as_bytes(), &mut g);
        let mut packed = Vec::new();
        for &r in ranges.iter() {
            varint(r as u64, &mut packed);
        }
        if !packed.is_empty() {
            len_field(0x12, &packed, &mut g);
        }
        len_field(0x12, &g, &mut b);
    }
    b
}

fn handle_raw(frame: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 1000, 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "handle returned {n}");
    out.truncate(n as usize);
    out
}

fn decode_reply(bytes: &[u8]) -> SMsg {
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(bytes).expect("reply decodes");
    reply.r#msg.expect("reply has an arm")
}

fn handle(frame: &[u8]) -> SMsg {
    decode_reply(&handle_raw(frame))
}

fn err_code(m: SMsg) -> String {
    match m {
        SMsg::Error(e) => e.r#code.as_str().to_string(),
        other => panic!("error expected, got {other:?}"),
    }
}

/// As map_frame, every LED moved up by `y` (a re-solve of the same fixture).
fn map_frame_at(map_id: &str, leds: u32, y: f64) -> Vec<u8> {
    let mut map = Box::new(pb::OutputMap::default());
    map.r#map_id = map_id.parse().unwrap();
    map.r#led_count = leds as i32;
    for i in 0..leds {
        let mut led = pb::LedEntry { r#id: i as i32, ..Default::default() };
        led.r#xyz.extend_from_slice(&[i as f64 * 0.01, y, 0.0]).unwrap();
        map.r#leds.push(led).unwrap();
    }
    let mut submit = pb::SubmitMap::default();
    submit.set_map(*map);
    encode(CMsg::SubmitMap(submit))
}

/// Replay `frame` as the boot does (lm_player_replay): the reply.
fn replay(frame: &[u8]) -> SMsg {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_replay(frame.as_ptr(), frame.len(), 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0);
    decode_reply(&out[..n as usize])
}

/// groups.pb as main.cpp stores it for the live map: the submit_groups frame + its map tag.
fn stored_groups(frame: &[u8]) -> Vec<u8> {
    let mut tag = [0u8; 6];
    assert!(unsafe { lm_groups_map_tag(tag.as_mut_ptr()) }, "a map is live");
    let mut f = frame.to_vec();
    f.extend_from_slice(&tag);
    f
}

#[test]
fn stored_groups_load_only_onto_their_map() {
    const LEDS: u32 = 64;
    let map_a = map_frame_at("m-fixture", LEDS, 0.0);
    let groups = groups_frame(Some(&body("m-fixture", &[("door", &[0, 4]), ("roof", &[10, 6])])), false);

    // The user's groups on map A, stored with A's tag.
    lm_player_init(LEDS);
    assert!(matches!(handle(&map_a), SMsg::ResultReady(_)));
    assert!(matches!(handle(&groups), SMsg::ResultReady(_)));
    let hash = unsafe { lm_groups_hash() };
    assert_ne!(hash, 0);
    let file = stored_groups(&groups);
    assert!(!unsafe { lm_groups_map_tag(core::ptr::null_mut()) }, "no buffer: nothing written");

    // A restart: map.pb, then groups.pb with its tag. They load (the tag is outside the
    // submit_groups message and names this map).
    lm_player_init(LEDS);
    assert!(matches!(handle(&map_a), SMsg::ResultReady(_)));
    assert!(matches!(replay(&file), SMsg::ResultReady(_)));
    assert!(unsafe { lm_groups_stored() } && unsafe { lm_groups_hash() } == hash);
    assert!(!unsafe { lm_groups_map_mismatch() });

    // A new map that then fails to save: the player dropped the groups with it; the lamp goes
    // back to map A (fs_map_restore) and groups.pb, kept, comes back with it.
    assert!(matches!(handle(&map_frame_at("m-new", LEDS, 0.0)), SMsg::ResultReady(_)));
    assert!(!unsafe { lm_groups_stored() });
    assert!(matches!(handle(&map_a), SMsg::ResultReady(_)));
    assert!(matches!(replay(&file), SMsg::ResultReady(_)), "the old map's groups come back");
    assert!(unsafe { lm_groups_stored() } && unsafe { lm_groups_hash() } == hash);

    // A power cut between a new map's commit and its groups' drop, the new map a re-solve with
    // the SAME map_id (moved LEDs): its boot refuses the old map's groups.pb.
    lm_player_init(LEDS);
    assert!(matches!(handle(&map_frame_at("m-fixture", LEDS, 0.5)), SMsg::ResultReady(_)));
    assert_eq!(err_code(replay(&file)), "map_mismatch");
    assert!(!unsafe { lm_groups_stored() }, "the new map never runs with the old map's groups");
    assert!(unsafe { lm_groups_map_mismatch() }, "main.cpp removes that groups.pb");
    assert!(!unsafe { lm_groups_map_mismatch() }, "taken once");
    // ...and with another map_id as well
    lm_player_init(LEDS);
    assert!(matches!(handle(&map_frame_at("m-other", LEDS, 0.0)), SMsg::ResultReady(_)));
    assert_eq!(err_code(replay(&file)), "map_mismatch");
    assert!(unsafe { lm_groups_map_mismatch() });

    // A groups.pb from firmware 1.19.5 (no tag) belongs to the stored map: it loads.
    lm_player_init(LEDS);
    assert!(matches!(handle(&map_a), SMsg::ResultReady(_)));
    assert!(matches!(replay(&groups), SMsg::ResultReady(_)));
    assert!(unsafe { lm_groups_stored() } && unsafe { lm_groups_hash() } == hash);

    // Back to 1.19.5 and forward again: 1.19.5 reads the tagged groups.pb (its reader takes the
    // submit_groups field and stops there), the user changes the groups, and 1.19.5 stores the
    // frame as the app sent it, without the tag. The new firmware, on the same stored map, takes
    // it: no tag means "the stored map's" (still checked against its map_id and LED count).
    let changed = groups_frame(Some(&body("m-fixture", &[("door", &[0, 8]), ("roof", &[12, 4])])), false);
    lm_player_init(LEDS);
    assert!(matches!(handle(&map_a), SMsg::ResultReady(_)));
    assert!(matches!(replay(&changed), SMsg::ResultReady(_)), "1.19.5's rewrite loads");
    assert!(unsafe { lm_groups_stored() } && unsafe { lm_groups_hash() } != hash, "the changed groups");
    assert!(!unsafe { lm_groups_map_mismatch() });
    // ...and once saved again here, it carries the tag once more and still loads.
    let retagged = stored_groups(&changed);
    lm_player_init(LEDS);
    assert!(matches!(handle(&map_a), SMsg::ResultReady(_)));
    assert!(matches!(replay(&retagged), SMsg::ResultReady(_)));
    assert!(!unsafe { lm_groups_map_mismatch() });

    // Groups refused for another reason (bad ranges) are not "another map's": main.cpp keeps
    // the file.
    let bad = groups_frame(Some(&body("m-fixture", &[("door", &[60, 10])])), false);
    assert_ne!(err_code(handle(&bad)), "map_mismatch");
    assert!(!unsafe { lm_groups_map_mismatch() });
}
