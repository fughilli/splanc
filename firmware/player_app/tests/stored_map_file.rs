//! get_stored_map out of the stored files: a start with less capacity than the stored map
//! has LEDs (an unconfigured lamp's 512, the P4's safe start of 256) keeps only the LEDs
//! below it resident, but a pull still hands back every LED and every association, from
//! map.pb / topo.pb (the host build keeps them in RAM, as main.cpp keeps the files).
//!
//! Locks:
//! - 1,024-LED map + topology on a 256-LED start: the pull is the uploaded OutputMap and
//!   Topology byte for byte; saved back, then on a start with room for all of it, all
//!   1,024 positions and associations are identical (bit for bit);
//! - the resident dump never answers with a short list (`map_unreadable`);
//! - a map replaced during a pull ends it with `map_changed`, never a mix;
//! - a missing or damaged file: `map_unreadable` when RAM doesn't hold the whole map,
//!   the resident dump (LM_STORED_RESIDENT) when it does.
//!
//! Own test binary (fresh process-global FFI state); one test, the steps in order.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_player_ffi::{
    lm_host_safe_start_boot, lm_host_stored_truncate, lm_led_store_bind, lm_led_store_bytes, lm_player_handle, lm_player_init,
    lm_stored_map_file, LM_STORED_RESIDENT,
};
use micropb::{MessageDecode, MessageEncode, PbEncoder};
use pb::ClientMessage_::Msg as CMsg;
use pb::ServerMessage_::Msg as SMsg;

const N: u32 = 1024;

fn encode_msg<M: MessageEncode>(m: &M) -> Vec<u8> {
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 262144>::new());
    m.encode(&mut enc).unwrap();
    enc.into_writer().to_vec()
}

fn encode(msg: CMsg) -> Vec<u8> {
    encode_msg(&pb::ClientMessage { r#msg: Some(msg) })
}

fn decode_reply(out: &[u8]) -> SMsg {
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(out).expect("reply decodes");
    reply.r#msg.expect("reply has an arm")
}

fn handle(frame: &[u8]) -> SMsg {
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_player_handle(frame.as_ptr(), frame.len(), 1000, 1000, out.as_mut_ptr(), out.len()) };
    assert!(n > 0, "handle returned {n}");
    decode_reply(&out[..n as usize])
}

/// A get_stored_map window as main.cpp answers it: from the files, else (LM_STORED_RESIDENT)
/// the locked dump.
fn window(offset: usize, file: bool) -> Result<SMsg, i32> {
    window_gen(offset, file, 0)
}

fn window_gen(offset: usize, file: bool, generation: u32) -> Result<SMsg, i32> {
    let req = encode(CMsg::GetStoredMap(pb::GetStoredMap {
        r#offset: offset as i32,
        r#max_len: 1024,
        r#generation: generation,
    }));
    if !file {
        return Ok(handle(&req));
    }
    let mut out = vec![0u8; 4096];
    let n = unsafe { lm_stored_map_file(req.as_ptr(), req.len(), out.as_mut_ptr(), out.len()) };
    if n < 0 {
        return Err(n);
    }
    Ok(decode_reply(&out[..n as usize]))
}

/// A whole pull from the files: the assembled MappingBundle bytes, or the error code.
fn pull() -> Result<Vec<u8>, String> {
    let mut got = Vec::new();
    loop {
        match window(got.len(), true) {
            Ok(SMsg::StoredMapChunk(c)) => {
                if c.r#data.is_empty() {
                    break;
                }
                got.extend_from_slice(&c.r#data);
                if got.len() >= c.r#total_len as usize {
                    break;
                }
            }
            Ok(SMsg::Error(e)) => return Err(e.r#code.as_str().to_string()),
            Ok(_) => panic!("unexpected reply"),
            Err(n) => return Err(format!("rc {n}")),
        }
    }
    Ok(got)
}

/// LED `id`'s position: not exactly representable in F24, so a resident copy shows.
fn xyz_of(id: u32) -> [f64; 3] {
    [id as f64 * 0.001_234_567, 1.0 + id as f64 * 0.000_765_432_1, -0.5 + (id % 7) as f64 * 0.012_345_67]
}

fn map_of(map_id: &str, shift: f64) -> pb::OutputMap {
    let mut map = pb::OutputMap::default();
    map.r#map_id = map_id.parse().unwrap();
    map.r#led_count = N as i32;
    // Every 10th LED unmapped, like a real scan.
    for id in 0..N {
        if id % 10 == 9 {
            map.r#unmapped.push(id as i32).unwrap();
            continue;
        }
        let mut led = pb::LedEntry { r#id: id as i32, ..Default::default() };
        let p = xyz_of(id);
        led.r#xyz.extend_from_slice(&[p[0] + shift, p[1], p[2]]).unwrap();
        map.r#leds.push(led).unwrap();
    }
    map
}

fn topo_of(map_id: &str) -> pb::Topology {
    let mut topo = pb::Topology { r#map_id: map_id.parse().unwrap(), ..Default::default() };
    for id in 0..2 {
        let mut bp = pb::BranchPoint { r#id: id, ..Default::default() };
        bp.r#xyz.extend_from_slice(&[id as f64, 0.0, 0.0]).unwrap();
        topo.r#branch_points.push(bp).unwrap();
    }
    topo.r#segments
        .push(pb::TopologySegment { r#id: 7, r#a: 0, r#b: 1, r#length: 2.0, ..Default::default() })
        .unwrap();
    for id in 0..N {
        topo.r#associations
            .push(pb::LedAssociation {
                r#led_id: id as i32,
                r#segment_id: 7,
                r#foot_arclength: id as f64 / N as f64 * 2.0,
                r#d_perp: 0.001 * (id % 5) as f64,
                ..Default::default()
            })
            .unwrap();
    }
    topo
}

fn submit_map(map: &pb::OutputMap) -> Vec<u8> {
    let mut s = pb::SubmitMap::default();
    s.set_map(map.clone());
    let frame = encode(CMsg::SubmitMap(s));
    let SMsg::ResultReady(_) = handle(&frame) else { panic!("map result_ready expected") };
    frame
}

fn submit_topo(topo: &pb::Topology) {
    let mut s = pb::SubmitTopology::default();
    s.set_topology(topo.clone());
    let SMsg::ResultReady(_) = handle(&encode(CMsg::SubmitTopology(s))) else {
        panic!("topology result_ready expected")
    };
}

/// A start with room for `leds` LEDs (the firmware binds its store at boot, then inits).
fn boot(leds: u32) {
    let bytes = lm_led_store_bytes(leds);
    let mem: &'static mut [u32] = Box::leak(vec![0u32; bytes.div_ceil(4)].into_boxed_slice());
    assert!(unsafe { lm_led_store_bind(mem.as_mut_ptr() as *mut u8, bytes, leds) });
    lm_player_init(64);
}

fn bundle(bytes: &[u8]) -> pb::MappingBundle {
    let mut b = pb::MappingBundle::default();
    b.decode_from_bytes(bytes).expect("bundle decodes");
    b
}

#[test]
fn stored_map_comes_from_the_files_whole() {
    let map = map_of("big", 0.0);
    let topo = topo_of("big");

    // The P4's safe start: 256 LEDs resident of the 1,024.
    boot(256);
    submit_map(&map);
    submit_topo(&topo);

    // The resident dump never cuts the map short.
    let Ok(SMsg::Error(e)) = window(0, false) else { panic!("error expected") };
    assert_eq!(e.r#code.as_str(), "map_unreadable");

    // The pull: the uploaded OutputMap and Topology, byte for byte.
    let got = pull().expect("pull");
    let b = bundle(&got);
    assert_eq!(encode_msg(b.map().unwrap()), encode_msg(&map), "map bytes");
    assert_eq!(encode_msg(b.topology().unwrap()), encode_msg(&topo), "topology bytes");
    let pulled_map = b.map().unwrap().clone();
    let pulled_topo = b.topology().unwrap().clone();

    // Saved back (the same map again: it keeps the topology), then a start with room for
    // all of it: identical, every position and association bit for bit.
    submit_map(&pulled_map);
    submit_topo(&pulled_topo);
    let again = pull().expect("pull after save-back");
    assert_eq!(again, got, "save-back changed nothing");

    boot(2048);
    submit_map(&pulled_map); // the boot replay of map.pb
    submit_topo(&pulled_topo);
    let full = bundle(&pull().expect("pull at full capacity"));
    let fm = full.map().unwrap().clone();
    assert_eq!(fm.r#leds.len(), map.r#leds.len());
    for (a, w) in fm.r#leds.iter().zip(map.r#leds.iter()) {
        assert_eq!(a.r#id, w.r#id);
        for k in 0..3 {
            assert_eq!(a.r#xyz[k].to_bits(), w.r#xyz[k].to_bits(), "LED {} axis {k}", w.r#id);
        }
    }
    assert_eq!(fm.r#unmapped, map.r#unmapped);
    assert_eq!(encode_msg(full.topology().unwrap()), encode_msg(&topo));

    // A map replaced during a pull ends it: map_changed, never a mix of two maps.
    boot(256);
    submit_map(&map);
    let Ok(SMsg::StoredMapChunk(first)) = window(0, true) else { panic!("chunk expected") };
    assert!(first.r#total_len as usize > 1024);
    submit_map(&map_of("other", 0.25));
    let Ok(SMsg::Error(e)) = window(1024, true) else { panic!("map_changed expected") };
    assert_eq!(e.r#code.as_str(), "map_changed");
    // A client that sends the generation back is held to its own pull exactly, even when
    // another pull started on the new map in between.
    let Ok(SMsg::StoredMapChunk(fresh)) = window(0, true) else { panic!("chunk expected") };
    assert!(first.r#generation != 0 && fresh.r#generation != first.r#generation);
    let Ok(SMsg::Error(e)) = window_gen(1024, true, first.r#generation) else {
        panic!("map_changed expected for the old generation")
    };
    assert_eq!(e.r#code.as_str(), "map_changed");
    let Ok(SMsg::StoredMapChunk(_)) = window_gen(1024, true, fresh.r#generation) else {
        panic!("the current generation's window expected")
    };
    // A new pull starts over and gets the new map.
    let b = bundle(&pull().expect("new pull"));
    assert_eq!(b.map().unwrap().r#map_id.as_str(), "other");
    assert!(b.topology().is_none(), "the old topology went with the old map");

    // A damaged or missing map file: not served; RAM doesn't hold the whole map, so
    // map_unreadable, never the short list.
    unsafe { lm_host_stored_truncate(0, 100) };
    assert_eq!(pull(), Err("map_unreadable".into()));
    unsafe { lm_host_stored_truncate(0, -1) };
    assert_eq!(pull(), Err("map_unreadable".into()));

    // On a start with room for the whole map, a missing file falls back to the resident
    // dump (main.cpp answers under the lock), which is whole.
    boot(2048);
    submit_map(&map);
    unsafe { lm_host_stored_truncate(0, -1) };
    assert_eq!(window(0, true).err(), Some(LM_STORED_RESIDENT));
    let Ok(SMsg::StoredMapChunk(c)) = window(0, false) else { panic!("resident chunk expected") };
    assert!(c.r#total_len > 0);
}

#[test]
fn a_safe_start_still_serves_the_stored_map() {
    // A 1,024-LED map + topology stored, then a safe start: nothing is loaded.
    let map = map_of("big", 0.0);
    let topo = topo_of("big");
    boot(2048);
    submit_map(&map);
    submit_topo(&topo);
    let want = pull().expect("pull before");
    unsafe { lm_host_safe_start_boot() };

    // The files, whole, though no map is loaded: never "no_map" (the app would take the lamp
    // for never mapped).
    let got = pull().expect("pull in safe start");
    assert_eq!(got, want, "the same bundle as before the safe start");
    let b = bundle(&got);
    assert_eq!(encode_msg(b.map().unwrap()), encode_msg(&map));
    assert_eq!(encode_msg(b.topology().unwrap()), encode_msg(&topo));

    // Saved back in the safe start (the app's save of what it pulled): the same map, so the
    // topology stays (#1453), and the pull is still identical.
    let pulled = b.map().unwrap().clone();
    submit_map(&pulled);
    assert_eq!(pull().expect("pull after save-back"), want, "save-back kept the topology");

    // A damaged map file: map_unreadable (nothing resident to fall back on), not no_map.
    unsafe { lm_host_stored_truncate(0, 100) };
    assert_eq!(pull(), Err("map_unreadable".into()));

    // A map stored without a topology: the map alone.
    boot(2048);
    submit_map(&map_of("other", 0.25));
    unsafe { lm_host_safe_start_boot() };
    let b = bundle(&pull().expect("safe start pull"));
    assert_eq!(b.map().unwrap().r#map_id.as_str(), "other");
    assert!(b.topology().is_none());

    // No map stored at all: no_map, as before.
    boot(2048);
    unsafe { lm_host_safe_start_boot() };
    assert_eq!(pull(), Err("no_map".into()));
}
