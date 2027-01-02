//! LED groups through the C ABI (docs/design/led-groups.md §2.6, §10.4 PR-1):
//! submit_groups is checked against the stored map, kept (host: in RAM, device: the
//! persisted frame) and echoed in get_stored_map (MappingBundle.groups, has_groups,
//! groups_hash); a new map drops it, the stored map sent again keeps it (#1453); a
//! sharded GROUPS upload reassembles to the same frame; a boot replay of map + groups
//! restores the echo. (A mesh member refuses a relayed submit_map: mesh_ffi.rs's tests.)
//!
//! ONE #[test]: the FFI state is process-global (as on the device).

use base64::Engine;
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_groups_hash, lm_groups_stored, lm_map_kept_fixture, lm_parse_upload_chunk, lm_player_handle, lm_player_init, lm_player_replay,
    LmUploadChunk, FEATURES,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;
use serde_json::Value;

fn case(name: &str) -> Value {
    let one = std::env::var("LEDGROUPS_CASE").expect("LEDGROUPS_CASE");
    let dir = std::path::Path::new(&one).parent().unwrap().to_path_buf();
    serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{name}.json"))).unwrap()).unwrap()
}

fn b64(v: &Value) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(v.as_str().unwrap()).unwrap()
}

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

fn replay(frame: &[u8]) {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_replay(frame.as_ptr(), frame.len(), 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0);
}

fn err_code(m: SMsg) -> String {
    match m {
        SMsg::Error(e) => e.r#code.as_str().to_string(),
        other => panic!("error expected, got {other:?}"),
    }
}

fn map_frame(map_id: &str, leds: u32) -> Vec<u8> {
    map_frame_at(map_id, leds, 0.0)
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

/// `frame` (one arm) with the last `n` bytes of its body gone and its length to match.
fn with_cut_body(frame: &[u8], n: usize) -> Vec<u8> {
    let key = frame.iter().position(|b| b & 0x80 == 0).unwrap() + 1;
    let body = key + frame[key..].iter().position(|b| b & 0x80 == 0).unwrap() + 1;
    let body = &frame[body..frame.len() - n];
    let (mut out, mut len) = (frame[..key].to_vec(), body.len());
    while len >= 0x80 {
        out.push(len as u8 | 0x80);
        len >>= 7;
    }
    out.push(len as u8);
    out.extend_from_slice(body);
    out
}

/// The stored-map dump in `window`-byte chunks: (bundle bytes, first chunk's
/// has_groups, first chunk's groups_hash).
fn pull(window: i32) -> (Vec<u8>, bool, u32) {
    let mut assembled = Vec::new();
    let mut first: Option<(bool, u32)> = None;
    loop {
        let g = pb::GetStoredMap { r#offset: assembled.len() as i32, r#max_len: window, ..Default::default() };
        let SMsg::StoredMapChunk(c) = handle(&encode(CMsg::GetStoredMap(g))) else {
            panic!("stored_map_chunk expected");
        };
        first.get_or_insert((c.r#has_groups, c.r#groups_hash));
        assert_eq!((c.r#has_groups, c.r#groups_hash), first.unwrap(), "every chunk says the same");
        if c.r#data.is_empty() {
            break;
        }
        assembled.extend_from_slice(&c.r#data);
        if assembled.len() >= c.r#total_len as usize {
            break;
        }
    }
    let (g, h) = first.unwrap();
    (assembled, g, h)
}

/// The first stored_map chunk's (has_topology, has_groups).
fn pull_head() -> (bool, bool) {
    let g = pb::GetStoredMap { r#offset: 0, r#max_len: 64, ..Default::default() };
    let SMsg::StoredMapChunk(c) = handle(&encode(CMsg::GetStoredMap(g))) else {
        panic!("stored_map_chunk expected");
    };
    (c.r#has_topology, c.r#has_groups)
}

/// An (empty) topology for `map_id`.
fn topo_frame(map_id: &str) -> Vec<u8> {
    let mut topo = pb::SubmitTopology::default();
    topo.set_topology(pb::Topology { r#map_id: map_id.parse().unwrap(), ..Default::default() });
    encode(CMsg::SubmitTopology(topo))
}

/// `frame` (a submit_map) through the sharded-upload path: main.cpp writes the windows to
/// flash and decodes the whole frame off it with lm_decode_upload_stream. True: result_ready.
fn stream_map(frame: &[u8]) -> bool {
    struct Src<'a> {
        b: &'a [u8],
        at: usize,
    }
    extern "C" fn refill(ctx: *mut core::ffi::c_void, dst: *mut u8, cap: usize) -> usize {
        // SAFETY: ctx is the Src below, live for the call.
        unsafe {
            let s = &mut *(ctx as *mut Src);
            let n = cap.min(s.b.len() - s.at).min(97);
            core::ptr::copy_nonoverlapping(s.b[s.at..].as_ptr(), dst, n);
            s.at += n;
            n
        }
    }
    extern "C" fn rewind(ctx: *mut core::ffi::c_void) {
        // SAFETY: as refill.
        unsafe { (*(ctx as *mut Src)).at = 0 };
    }
    let mut src = Src { b: frame, at: 0 };
    let mut out = vec![0u8; 512];
    let n = unsafe {
        ledmapper_player_ffi::lm_decode_upload_stream(
            13,
            refill,
            rewind,
            &mut src as *mut Src as *mut core::ffi::c_void,
            frame.len(),
            out.as_mut_ptr(),
            out.len(),
        )
    };
    n > 0 && matches!(decode_reply(&out[..n as usize]), SMsg::ResultReady(_))
}

/// The bundle's MappingBundle.groups bytes (field 3), if any.
fn bundle_groups(bundle: &[u8]) -> Option<Vec<u8>> {
    let mut p = 0usize;
    let rd = |p: &mut usize| -> u64 {
        let (mut v, mut s) = (0u64, 0);
        loop {
            let b = bundle[*p];
            *p += 1;
            v |= u64::from(b & 0x7f) << s;
            if b & 0x80 == 0 {
                return v;
            }
            s += 7;
        }
    };
    let mut out = None;
    while p < bundle.len() {
        let tag = rd(&mut p);
        assert_eq!(tag & 7, 2, "bundle fields are all LEN");
        let n = rd(&mut p) as usize;
        if tag >> 3 == 3 {
            out = Some(bundle[p..p + n].to_vec());
        }
        p += n;
    }
    out
}

#[test]
fn led_groups_store_and_echo() {
    lm_player_init(64);
    assert!(FEATURES.contains(&"led_groups"), "every build says led_groups");
    let SMsg::Welcome(w) = handle(&encode(CMsg::Hello(pb::Hello::default()))) else { panic!() };
    assert!(w.r#features.iter().any(|f| f.as_str() == "led_groups"));

    let radiolarian = case("radiolarian");
    let rbody = b64(&radiolarian["encoded"]);
    let rhash = radiolarian["groups_hash"].as_u64().unwrap() as u32;
    let map_id = "m-ledgroups";

    // No map yet: nothing to check the groups against.
    assert_eq!(err_code(handle(&groups_frame(Some(&rbody), false))), "no_map");

    // The map, then its groups.
    let mframe = map_frame(map_id, 300);
    let SMsg::ResultReady(_) = handle(&mframe) else { panic!("map stored") };
    let (_, has, h) = pull(1024);
    assert!(!has);
    assert_eq!(h, 0);

    let gframe = groups_frame(Some(&rbody), false);
    // The host encoder writes the same frame byte for byte.
    {
        let mut g = pb::SubmitGroups::default();
        let mut lg = pb::LedGroups { r#map_id: map_id.parse().unwrap(), ..Default::default() };
        for g in radiolarian["groups"]["groups"].as_array().unwrap() {
            let mut e = pb::LedGroup { r#path: g["path"].as_str().unwrap().parse().unwrap(), ..Default::default() };
            for r in g["ranges"].as_array().unwrap() {
                e.r#ranges.push(r.as_u64().unwrap() as u32).unwrap();
            }
            lg.r#groups.push(e).unwrap();
        }
        g.set_groups(lg);
        assert_eq!(encode(CMsg::SubmitGroups(g)), gframe, "micropb host encoding == the reference bytes");
    }
    let SMsg::ResultReady(r) = handle(&gframe) else { panic!("groups stored") };
    assert_eq!(r.r#map_id.as_str(), map_id);
    assert!(unsafe { lm_groups_stored() });
    assert_eq!(unsafe { lm_groups_hash() }, rhash, "device hash == the hosts' (shared case)");

    // Echoed: in any window size, the bundle ends with the exact LedGroups bytes.
    for window in [40, 333, 1024] {
        let (bundle, has, h) = pull(window);
        assert!(has, "window {window}: has_groups");
        assert_eq!(h, rhash, "window {window}: groups_hash");
        assert_eq!(bundle_groups(&bundle).as_deref(), Some(&rbody[..]), "window {window}");
    }
    // ...and the host profile decodes it.
    {
        let (bundle, _, _) = pull(1024);
        let mut b = Box::new(pb::MappingBundle::default());
        b.decode_from_bytes(&bundle).expect("bundle decodes");
        assert_eq!(b.r#groups.r#map_id.as_str(), map_id);
        assert_eq!(b.r#groups.r#groups.len(), 18);
        assert_eq!(b.r#groups.r#groups[6].r#path.as_str(), "tips.tip1");
        assert_eq!(&b.r#groups.r#groups[6].r#ranges[..], &[180, 10]);
    }

    // Refusals keep what is stored.
    let other = body("m-other", &[("tips", &[0, 4])]);
    assert_eq!(err_code(handle(&groups_frame(Some(&other), false))), "map_mismatch");
    let upper = body(map_id, &[("Tips", &[0, 4])]);
    assert_eq!(err_code(handle(&groups_frame(Some(&upper), false))), "bad_groups");
    let past = body(map_id, &[("tips", &[298, 3])]);
    assert_eq!(err_code(handle(&groups_frame(Some(&past), false))), "bad_groups");
    let big_ranges: Vec<u32> = (0..2500).flat_map(|i| [i * 2 % 300, 1]).collect();
    let big = body(map_id, &[("big", &big_ranges)]);
    assert!(big.len() > 4096);
    assert_eq!(err_code(handle(&groups_frame(Some(&big), false))), "groups_too_large");
    assert_eq!(unsafe { lm_groups_hash() }, rhash, "the stored groups survive a refusal");
    assert_eq!(bundle_groups(&pull(1024).0).as_deref(), Some(&rbody[..]));

    // Group modules are fx_link's (led-groups PR-3, tests/led_link.rs): a truncated one
    // is refused.
    let mut sm = pb::SubmitModule::default();
    sm.r#fxm.extend_from_slice(b"FXM1").unwrap();
    assert_eq!(err_code(handle(&encode(CMsg::SubmitModule(sm)))), "bad_module");

    // Clear.
    let SMsg::ResultReady(r) = handle(&groups_frame(None, true)) else { panic!("cleared") };
    assert_eq!(r.r#map_id.as_str(), map_id);
    assert!(!unsafe { lm_groups_stored() });
    let (bundle, has, h) = pull(1024);
    assert!(!has);
    assert_eq!(h, 0);
    assert_eq!(bundle_groups(&bundle), None);

    // A sharded GROUPS upload (UploadChunk kind 3): main.cpp reassembles the windows and
    // dispatches the frame whole, exactly as here.
    let mut reassembled = Vec::new();
    let windows: Vec<&[u8]> = gframe.chunks(256).collect();
    for (seq, w) in windows.iter().enumerate() {
        let mut ch = pb::UploadChunk {
            r#upload_id: 7,
            r#seq: seq as u32,
            r#last: seq + 1 == windows.len(),
            r#kind: pb::UploadChunk_::Kind::Groups,
            ..Default::default()
        };
        ch.r#payload.extend_from_slice(w).unwrap();
        let f = encode(CMsg::UploadChunk(ch));
        let mut v = LmUploadChunk { upload_id: 0, seq: 0, payload_off: 0, payload_len: 0, kind: 0, last: 0, total: 0 };
        assert_eq!(unsafe { lm_parse_upload_chunk(f.as_ptr(), f.len(), &mut v) }, 1);
        assert_eq!(v.kind, 3, "kind GROUPS");
        reassembled.extend_from_slice(&f[v.payload_off as usize..(v.payload_off + v.payload_len) as usize]);
    }
    assert_eq!(reassembled, gframe);
    let SMsg::ResultReady(_) = handle(&reassembled) else { panic!("sharded groups stored") };
    assert_eq!(unsafe { lm_groups_hash() }, rhash);

    // A boot replays map, topology, groups (the persisted frames, verbatim): the echo
    // comes back.
    lm_player_init(64);
    assert!(!unsafe { lm_groups_stored() });
    replay(&mframe);
    replay(&gframe);
    assert_eq!(unsafe { lm_groups_hash() }, rhash);
    let (bundle, has, h) = pull(1024);
    assert!(has);
    assert_eq!(h, rhash);
    assert_eq!(bundle_groups(&bundle).as_deref(), Some(&rbody[..]));

    // The stored map sent again (#1453; the field's "map, then effect" habit): same id,
    // LED count and positions, so the groups, the topology and the group modules stay, in
    // RAM and (lm_map_kept_fixture: main.cpp keeps their files) on flash.
    let SMsg::ResultReady(_) = handle(&topo_frame(map_id)) else { panic!("topology stored") };
    assert!(pull_head().0, "topology stored");
    let SMsg::ResultReady(_) = handle(&mframe) else { panic!("map stored") };
    assert!(unsafe { lm_map_kept_fixture() }, "main.cpp keeps the groups and topology files");
    assert!(unsafe { lm_groups_stored() });
    assert_eq!(unsafe { lm_groups_hash() }, rhash);
    let (bundle, has, h) = pull(1024);
    assert!(has);
    assert_eq!(h, rhash, "get_stored_map: the same groupsHash");
    assert_eq!(bundle_groups(&bundle).as_deref(), Some(&rbody[..]));
    assert!(pull_head().0, "the topology stays");
    // Again, the way a large map arrives (sharded, decoded off flash by the stream path).
    assert!(stream_map(&mframe));
    assert!(unsafe { lm_map_kept_fixture() });
    assert_eq!(pull(1024).2, rhash);

    // A reboot after it replays the files main.cpp kept: the groups come back.
    lm_player_init(64);
    replay(&mframe);
    replay(&gframe);
    let (bundle, has, h) = pull(1024);
    assert!(has);
    assert_eq!(h, rhash, "the boot replay restores the same groups");
    assert_eq!(bundle_groups(&bundle).as_deref(), Some(&rbody[..]));
    // ...and the same map sent once more after the boot still keeps them (the replay
    // recorded what the stored map is).
    let SMsg::ResultReady(_) = handle(&mframe) else { panic!("map stored") };
    assert!(unsafe { lm_map_kept_fixture() });
    assert_eq!(pull(1024).2, rhash);

    // A real map change drops the groups and topology (D-704): another LED count, another
    // map id, or the same id and count with moved LEDs (a re-solve).
    for (what, frame) in [
        ("led_count", map_frame(map_id, 299)),
        ("map_id", map_frame("m-ledgroups2", 300)),
        ("positions", map_frame_at(map_id, 300, 0.25)),
    ] {
        // Back to the stored map + its groups + a topology first.
        let SMsg::ResultReady(_) = handle(&mframe) else { panic!("{what}: map") };
        let SMsg::ResultReady(_) = handle(&gframe) else { panic!("{what}: groups") };
        let SMsg::ResultReady(_) = handle(&topo_frame(map_id)) else { panic!("{what}: topology") };
        assert_eq!(pull(1024).2, rhash, "{what}");
        let SMsg::ResultReady(_) = handle(&frame) else { panic!("{what}: new map stored") };
        assert!(!unsafe { lm_map_kept_fixture() }, "{what}: main.cpp drops the files");
        assert!(!unsafe { lm_groups_stored() }, "{what}");
        let (bundle, has, h) = pull(1024);
        assert!(!has, "{what}");
        assert_eq!(h, 0, "{what}");
        assert_eq!(bundle_groups(&bundle), None, "{what}");
        assert!(!pull_head().0, "{what}: the topology goes");
    }
    // A cut frame isn't a message: refused before the stored map is touched, and all of it stays.
    let SMsg::ResultReady(_) = handle(&mframe) else { panic!("map") };
    let SMsg::ResultReady(_) = handle(&gframe) else { panic!("groups") };
    let mut bad = mframe.clone();
    bad.truncate(bad.len() - 3);
    let SMsg::Error(_) = handle(&bad) else { panic!("a cut frame is refused") };
    assert!(unsafe { lm_groups_stored() });
    let (bundle, has, h) = pull(1024);
    assert!(has);
    assert_eq!(h, rhash);
    assert_eq!(bundle_groups(&bundle).as_deref(), Some(&rbody[..]));
    // A whole message whose map fails to decode keeps nothing (the old positions are gone).
    let bad = with_cut_body(&mframe, 3);
    let SMsg::Error(_) = handle(&bad) else { panic!("a broken map is refused") };
    assert!(!unsafe { lm_map_kept_fixture() });
    assert!(!unsafe { lm_groups_stored() });

    // Every other shared case is accepted on a map of its size with the shared hash.
    for name in ["overlap", "implicit_parents", "empty_group", "missing_path", "single_led", "fragmented_2048", "deep4"] {
        let c = case(name);
        let leds = c["led_count"].as_u64().unwrap() as u32;
        let SMsg::ResultReady(_) = handle(&map_frame(map_id, leds)) else { panic!("{name}: map") };
        let b = b64(&c["encoded"]);
        let SMsg::ResultReady(_) = handle(&groups_frame(Some(&b), false)) else { panic!("{name}: groups") };
        assert_eq!(unsafe { lm_groups_hash() }, c["groups_hash"].as_u64().unwrap() as u32, "{name}");
        let (bundle, has, h) = pull(1024);
        assert!(has, "{name}");
        assert_eq!(h, c["groups_hash"].as_u64().unwrap() as u32, "{name}");
        assert_eq!(bundle_groups(&bundle).as_deref(), Some(&b[..]), "{name}");
    }
}
