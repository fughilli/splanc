//! Phase 3 acceptance (docs/esp32-led-mapping-plan.md): a chunked map upload
//! decodes into the arena, OOM at capacity+1 is clean (bounded error +
//! rollback, no panic), and persistence round-trips through the SAME decode
//! path (the NVS model: opaque blob keyed by map id, OOM re-checked on
//! reload).
//!
//! Fixtures are built with the GENERATED micropb encoder (the byte-parity
//! conformance suite pins it to canonical protobuf) and, for topology, taken
//! from the cross-language golden frames — the store decodes real phone
//! bytes, not hand-rolled ones.

// The fixtures build micropb-generated messages field-by-field: scalar fields
// are assigned while repeated fields are populated in place via
// `extend_from_slice(..)?`/`push(..)?`, so struct-literal init doesn't apply
// uniformly. Reassign-after-default is the natural shape here.
#![allow(clippy::field_reassign_with_default)]

use base64::Engine;
use ledmapper_arena::Arena;
use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_store::{
    decode_submit_map, decode_submit_map_streamed, decode_submit_topology,
    decode_submit_topology_streamed, envelope_arm, parse_upload_chunk, topology_counts, BlobStore,
    BlockReader, ChunkedReader, StoreError, StoredAssociation, StoredBranchPoint, StoredLed,
    StoredSegment, TopoCounts, ARM_SUBMIT_MAP, ARM_SUBMIT_TOPOLOGY,
};
use micropb::{MessageEncode, PbEncoder};
use std::collections::HashMap;

// -- fixtures ---------------------------------------------------------------

fn encode_client(msg: pb::ClientMessage_::Msg) -> Vec<u8> {
    let env = pb::ClientMessage { r#msg: Some(msg) };
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 131072>::new());
    env.encode(&mut enc).expect("fixture encodes");
    enc.into_writer().to_vec()
}

/// A submit_map frame with `n` LEDs (id i at [i, 2i, -i] mm-ish values),
/// including fields the store must SKIP (timestamps, trajectory, stats).
fn submit_map_frame(n: usize) -> Vec<u8> {
    submit_sparse_map_frame(n, &[])
}

/// A submit_map frame for an `n`-LED strip that leaves the `unmapped` ids out of
/// `leds` (and lists them in `unmapped`), the way a partial scan uploads.
fn submit_sparse_map_frame(n: usize, unmapped: &[usize]) -> Vec<u8> {
    let mut map = Box::new(pb::OutputMap::default());
    map.r#map_id = "m-test".parse().unwrap();
    map.r#created_at = "2026-07-12T00:00:00Z".parse().unwrap();
    map.r#units = "meters".parse().unwrap();
    map.r#frame = "gravity_leveled".parse().unwrap();
    map.r#led_count = n as i32;
    for i in (0..n).filter(|i| !unmapped.contains(i)) {
        let mut led = pb::LedEntry::default();
        led.r#id = i as i32;
        led.r#xyz
            .extend_from_slice(&[i as f64 * 0.001, i as f64 * 0.002, -(i as f64) * 0.001])
            .unwrap();
        led.r#confidence = 0.9;
        led.r#n_views = 12;
        map.r#leds.push(led).expect("fixture within generated caps");
    }
    for &i in unmapped {
        map.r#unmapped.push(i as i32).unwrap();
    }
    for i in 0..8 {
        let mut p = pb::Vec3::default();
        p.r#v.extend_from_slice(&[i as f64, 0.0, 0.0]).unwrap();
        map.r#trajectory.push(p).unwrap();
    }
    let mut stats = pb::OutputMapStats::default();
    stats.r#rms_reproj_px_global = 0.7;
    map.set_stats(stats);
    let mut submit = pb::SubmitMap::default();
    submit.set_map(*map);
    encode_client(pb::ClientMessage_::Msg::SubmitMap(submit))
}

/// A submit_topology frame for an `n_leds`-LED fixture: one association per LED
/// spread across `n_segments` segments, each carrying a `pts_per_seg`-point
/// polyline, plus `n_branch` branch points. This is the shape a real solver
/// emits for a scan of this size — the growable topology lists (associations,
/// per-segment polylines) are what churn the decode arena (FUG-74).
fn submit_topology_frame(
    n_leds: usize,
    n_segments: usize,
    pts_per_seg: usize,
    n_branch: usize,
) -> Vec<u8> {
    let mut topo = Box::new(pb::Topology::default());
    topo.r#map_id = "m-test".parse().unwrap();
    for i in 0..n_branch {
        let mut bp = pb::BranchPoint::default();
        bp.r#id = i as i32;
        bp.r#xyz
            .extend_from_slice(&[i as f64 * 0.01, 0.1, -(i as f64) * 0.01])
            .unwrap();
        topo.r#branch_points.push(bp).expect("within generated caps");
    }
    for s in 0..n_segments {
        let mut seg = pb::TopologySegment::default();
        seg.r#id = s as i32;
        seg.r#a = s as i32;
        seg.r#b = if s + 1 < n_segments { s as i32 + 1 } else { -1 };
        seg.r#length = 1.0;
        for p in 0..pts_per_seg {
            let mut v = pb::Vec3::default();
            let t = p as f64 / pts_per_seg as f64;
            v.r#v.extend_from_slice(&[t, 0.02 * s as f64, -t]).unwrap();
            seg.r#polyline.push(v).expect("within generated caps");
        }
        topo.r#segments.push(seg).expect("within generated caps");
    }
    for i in 0..n_leds {
        let mut a = pb::LedAssociation::default();
        a.r#led_id = i as i32;
        a.r#segment_id = (i % n_segments.max(1)) as i32;
        a.r#foot_arclength = i as f64 * 0.001;
        a.r#d_perp = 0.003;
        topo.r#associations.push(a).expect("within generated caps");
    }
    let mut submit = pb::SubmitTopology::default();
    submit.set_topology(*topo);
    encode_client(pb::ClientMessage_::Msg::SubmitTopology(submit))
}

// Hand-rolled wire encoding for topology shapes past the host micropb caps
// (Topology.segments max_len 32): the same fields, numbered per ledmapper.proto.
fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}
fn put_int(out: &mut Vec<u8>, field: u32, v: i32) {
    put_varint(out, u64::from(field << 3));
    put_varint(out, v as i64 as u64);
}
fn put_double(out: &mut Vec<u8>, field: u32, v: f64) {
    put_varint(out, u64::from(field << 3 | 1));
    out.extend_from_slice(&v.to_le_bytes());
}
fn put_len(out: &mut Vec<u8>, field: u32, body: &[u8]) {
    put_varint(out, u64::from(field << 3 | 2));
    put_varint(out, body.len() as u64);
    out.extend_from_slice(body);
}
fn packed_doubles(v: &[f64]) -> Vec<u8> {
    v.iter().flat_map(|d| d.to_le_bytes()).collect()
}

/// Like [`submit_topology_frame`], but segment `s` carries `pts[s]` polyline
/// points (real scans have uneven segments) and any count is allowed.
fn submit_topology_frame_shaped(n_leds: usize, pts: &[usize], n_branch: usize) -> Vec<u8> {
    let n_segments = pts.len();
    let mut topo = Vec::new();
    put_len(&mut topo, 1, b"m-test");
    for i in 0..n_branch {
        let mut bp = Vec::new();
        put_int(&mut bp, 1, i as i32);
        put_len(&mut bp, 2, &packed_doubles(&[i as f64 * 0.01, 0.1, -(i as f64) * 0.01]));
        put_len(&mut topo, 2, &bp);
    }
    for (s, &n) in pts.iter().enumerate() {
        let mut seg = Vec::new();
        put_int(&mut seg, 1, s as i32);
        put_int(&mut seg, 2, s as i32);
        put_int(&mut seg, 3, if s + 1 < n_segments { s as i32 + 1 } else { -1 });
        for p in 0..n {
            let t = p as f64 / n as f64;
            let mut v = Vec::new();
            put_len(&mut v, 1, &packed_doubles(&[t, 0.02 * s as f64, -t]));
            put_len(&mut seg, 4, &v);
        }
        put_double(&mut seg, 5, 1.0);
        put_len(&mut topo, 3, &seg);
    }
    for i in 0..n_leds {
        let mut a = Vec::new();
        put_int(&mut a, 1, i as i32);
        put_int(&mut a, 2, (i % n_segments.max(1)) as i32);
        put_double(&mut a, 3, i as f64 * 0.001);
        put_double(&mut a, 4, 0.003);
        put_len(&mut topo, 4, &a);
    }
    let mut submit = Vec::new();
    put_len(&mut submit, 1, &topo);
    let mut frame = Vec::new();
    put_len(&mut frame, ARM_SUBMIT_TOPOLOGY, &submit);
    frame
}

fn chunks(bytes: &[u8], size: usize) -> Vec<&[u8]> {
    bytes.chunks(size).collect()
}

/// Wrap `payload` (a slice of an encoded submit_* frame) as one UploadChunk
/// ClientMessage window — exactly what the web client puts on the wire.
fn upload_chunk_frame(
    upload_id: u32,
    seq: u32,
    last: bool,
    kind: pb::UploadChunk_::Kind,
    payload: &[u8],
) -> Vec<u8> {
    let mut c = pb::UploadChunk::default();
    c.r#upload_id = upload_id;
    c.r#seq = seq;
    c.r#last = last;
    c.r#kind = kind;
    c.r#payload
        .extend_from_slice(payload)
        .expect("window within host payload cap");
    encode_client(pb::ClientMessage_::Msg::UploadChunk(c))
}

/// The exact round trip the wss transport performs: slice `frame` into `win`
/// windows, wrap each as an UploadChunk, parse it back with the firmware's
/// parser, and copy the payloads into one accumulation buffer.
fn reassemble_via_chunks(frame: &[u8], win: usize, kind: pb::UploadChunk_::Kind) -> Vec<u8> {
    let mut acc = Vec::new();
    let mut seq = 0u32;
    let mut off = 0usize;
    loop {
        let end = (off + win).min(frame.len());
        let last = end >= frame.len();
        let wire = upload_chunk_frame(7, seq, last, kind, &frame[off..end]);
        let v = parse_upload_chunk(&wire)
            .expect("well-formed frame")
            .expect("is an upload_chunk");
        assert_eq!(v.upload_id, 7);
        assert_eq!(v.seq, seq);
        assert_eq!(v.last, last);
        assert_eq!(v.kind, kind.0 as u32);
        assert_eq!(v.payload, &frame[off..end], "payload slice round-trips");
        acc.extend_from_slice(v.payload);
        if last {
            break;
        }
        off = end;
        seq += 1;
    }
    acc
}

fn golden_client_frames() -> Vec<Vec<u8>> {
    let path = std::env::var("GOLDEN_PROTO_FRAMES").unwrap();
    let json: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let b64 = base64::engine::general_purpose::STANDARD;
    json["frames"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| f["direction"] == "client")
        .map(|f| b64.decode(f["frameB64"].as_str().unwrap()).unwrap())
        .collect()
}

// -- the acceptance ----------------------------------------------------------

#[test]
fn chunked_map_upload_decodes_into_the_arena() {
    let frame = submit_map_frame(1024);
    assert_eq!(envelope_arm(&frame), Some(ARM_SUBMIT_MAP));

    let mut buf = vec![0u8; 32 * 1024];
    let arena = Arena::new(&mut buf);
    // Odd-sized fragments: varints/doubles straddle chunk boundaries.
    let segs = chunks(&frame, 977);
    let reader = ChunkedReader::new(&segs);
    let map = decode_submit_map(reader, frame.len(), &arena).expect("decodes");

    assert_eq!(map.map_id.as_str(), "m-test");
    assert_eq!(map.led_count, 1024);
    assert_eq!(map.leds.len(), 1024);
    assert_eq!(map.leds[0], StoredLed { id: 0, xyz: [0.0; 3] });
    assert_eq!(map.leds[513].id, 513);
    let xyz = map.leds[513].xyz;
    assert!((xyz[0] - 0.513).abs() < 1e-6 && (xyz[2] + 0.513).abs() < 1e-6);
    // The one exact region + nothing else: 1024 entries, no growth waste.
    assert_eq!(
        arena.used(),
        1024 * core::mem::size_of::<StoredLed>(),
        "leds must land in one exactly-sized region"
    );
}

#[test]
fn sharded_map_upload_reassembles_and_decodes_identically() {
    // A ~150-LED map is the size that OOMed the wss handshake as one record
    // (FUG-74); the client shards it and the transport reassembles the windows.
    let frame = submit_map_frame(150);
    assert_eq!(envelope_arm(&frame), Some(ARM_SUBMIT_MAP));
    let acc = reassemble_via_chunks(&frame, 4096, pb::UploadChunk_::Kind::Map);
    assert_eq!(acc, frame, "reassembled bytes are byte-identical to the frame");

    let mut buf = vec![0u8; 16 * 1024];
    let arena = Arena::new(&mut buf);
    let map = decode_submit_map(acc.as_slice(), acc.len(), &arena).expect("decodes");
    assert_eq!(map.map_id.as_str(), "m-test");
    assert_eq!(map.led_count, 150);
    assert_eq!(map.leds.len(), 150);
    assert_eq!(map.leds[149].id, 149);
}

#[test]
fn sharded_topology_upload_reassembles_and_decodes_identically() {
    let frame = submit_topology_frame(150, 12, 20, 12);
    assert_eq!(envelope_arm(&frame), Some(ARM_SUBMIT_TOPOLOGY));
    let acc = reassemble_via_chunks(&frame, 4096, pb::UploadChunk_::Kind::Topology);
    assert_eq!(acc, frame);

    let mut buf = vec![0u8; 16 * 1024];
    let arena = Arena::new(&mut buf);
    let topo = decode_submit_topology(acc.as_slice(), acc.len(), &arena).expect("decodes");
    assert_eq!(topo.map_id.as_str(), "m-test");
    assert_eq!(topo.associations.len(), 150);
    assert_eq!(topo.segments.len(), 12);
}

#[test]
fn streamed_map_matches_the_arena_decode() {
    // The flash-backed path: stream each LED to a sink (no whole-map arena), and
    // assert it produces exactly what the arena decoder does.
    let frame = submit_map_frame(1024);
    let mut buf = vec![0u8; 32 * 1024];
    let arena = Arena::new(&mut buf);
    let want = decode_submit_map(frame.as_slice(), frame.len(), &arena).expect("arena decodes");

    let mut got: Vec<StoredLed> = Vec::new();
    let mut seen_count = 0u32;
    let (map_id, led_count) =
        decode_submit_map_streamed(frame.as_slice(), frame.len(), |idx, lc, led| {
            assert_eq!(idx as usize, got.len(), "sink indices are dense + in order");
            seen_count = lc;
            got.push(*led);
            Ok(())
        })
        .expect("streams");
    assert_eq!(map_id.as_str(), want.map_id.as_str());
    assert_eq!(led_count, want.led_count);
    assert_eq!(seen_count, want.led_count);
    assert_eq!(got.as_slice(), want.leds, "streamed LEDs == arena LEDs, byte-for-byte");
}

#[test]
fn streamed_sparse_map_hands_the_sink_real_led_ids() {
    // A partial scan omits its unmapped LEDs, so the sink's index (the entry's
    // position in the list) diverges from the LED id after the first gap. The
    // sink must see each LED's real id + xyz so the caller can key by id.
    let unmapped = [0usize, 1, 40, 47, 49, 51, 52, 53, 249];
    let frame = submit_sparse_map_frame(250, &unmapped);
    let mut got: Vec<(u32, StoredLed)> = Vec::new();
    let (map_id, led_count) =
        decode_submit_map_streamed(frame.as_slice(), frame.len(), |idx, lc, led| {
            assert_eq!(lc, 250, "led_count is the whole strip, not the entry count");
            got.push((idx, *led));
            Ok(())
        })
        .expect("streams");
    assert_eq!(map_id.as_str(), "m-test");
    assert_eq!(led_count, 250);
    let want_ids: Vec<u32> = (0..250u32).filter(|i| !unmapped.contains(&(*i as usize))).collect();
    assert_eq!(got.len(), want_ids.len());
    for (k, ((idx, led), id)) in got.iter().zip(&want_ids).enumerate() {
        assert_eq!(*idx as usize, k, "index is the list position");
        assert_eq!(led.id, *id, "entry {k} carries its real LED id");
        let i = *id as f64;
        let want = [(i * 0.001) as f32, (i * 0.002) as f32, (-i * 0.001) as f32];
        assert_eq!(led.xyz, want, "xyz of LED {id}");
    }
}

#[test]
fn streamed_topology_matches_the_arena_decode() {
    let frame = submit_topology_frame(150, 12, 20, 12);
    let mut buf = vec![0u8; 32 * 1024];
    let arena = Arena::new(&mut buf);
    let want = decode_submit_topology(frame.as_slice(), frame.len(), &arena).expect("arena");

    // Segments/branch points still land in a (small) arena; associations stream.
    let mut sbuf = vec![0u8; 16 * 1024];
    let sarena = Arena::new(&mut sbuf);
    let mut assocs: Vec<StoredAssociation> = Vec::new();
    let mut reader = frame.as_slice();
    let geom = decode_submit_topology_streamed(
        &mut reader,
        |r: &mut &[u8]| *r = frame.as_slice(),
        frame.len(),
        &sarena,
        |a: &StoredAssociation| {
            assocs.push(*a);
            Ok(())
        },
    )
    .expect("streams");
    assert_eq!(geom.map_id.as_str(), want.map_id.as_str());
    assert_eq!(geom.segments.len(), want.segments.len());
    assert_eq!(geom.branch_points.len(), want.branch_points.len());
    assert_eq!(assocs.len(), want.associations.len());
    assert_eq!(assocs.as_slice(), want.associations, "streamed associations == arena");
    // The resident geometry arena holds only per-segment data, NOT per-LED — so
    // it does not scale with LED count (the whole point of flash-backing).
    assert!(
        sarena.used() < 8 * 1024,
        "segment geometry stays small ({} bytes)",
        sarena.used()
    );
}

/// Exact-size streamed decode of `frame` into an `arena_bytes` arena: the
/// geometry (or the error), the arena bytes used, and the associations seen.
fn stream_topology(
    frame: &[u8],
    arena_bytes: usize,
) -> (Result<(Vec<StoredBranchPoint>, Vec<OwnedSegment>), StoreError>, usize, usize) {
    let mut buf = vec![0u8; arena_bytes];
    let arena = Arena::new(&mut buf);
    let mut n_assoc = 0usize;
    let mut reader = frame;
    let res = decode_submit_topology_streamed(
        &mut reader,
        |r: &mut &[u8]| *r = frame,
        frame.len(),
        &arena,
        |_: &StoredAssociation| {
            n_assoc += 1;
            Ok(())
        },
    )
    .map(|g| (g.branch_points.to_vec(), g.segments.iter().map(OwnedSegment::from).collect()));
    (res, arena.used(), n_assoc)
}

/// A StoredSegment with its polyline copied out of the arena.
#[derive(Debug, PartialEq)]
struct OwnedSegment {
    id: u32,
    a: i32,
    b: i32,
    length: f32,
    polyline: Vec<[f32; 3]>,
}

impl From<&StoredSegment<'_>> for OwnedSegment {
    fn from(s: &StoredSegment<'_>) -> Self {
        OwnedSegment { id: s.id, a: s.a, b: s.b, length: s.length, polyline: s.polyline.to_vec() }
    }
}

/// The scan from the field report: 462 LEDs, 27 junctions, 51 segments, 206
/// polyline vertices (49 segments of 4 points + 2 of 5). It failed with
/// map_too_large on the 8 KB grow-and-leak arena (~8.3 KB needed there).
fn field_scan_frame() -> Vec<u8> {
    let mut pts = vec![4usize; 51];
    pts[0] = 5;
    pts[1] = 5;
    assert_eq!(pts.iter().sum::<usize>(), 206);
    submit_topology_frame_shaped(462, &pts, 27)
}

#[test]
fn a_462_led_27_junction_scan_fits_the_topology_arena() {
    let frame = field_scan_frame();
    let mut rbuf = vec![0u8; 64 * 1024];
    let rarena = Arena::new(&mut rbuf);
    let want = decode_submit_topology(frame.as_slice(), frame.len(), &rarena).expect("reference");

    let counts = topology_counts(frame.as_slice(), frame.len()).expect("counts");
    assert_eq!(counts, TopoCounts { branch_points: 27, segments: 51, vertices: 206 });

    let (geom, used, n_assoc) = stream_topology(&frame, 12 * 1024);
    let (bps, segs) = geom.expect("fits the 12 KB arena");
    eprintln!("462-LED scan: {used} arena bytes (formula {})", counts.arena_bytes());
    assert_eq!(n_assoc, 462, "every association streamed exactly once (pass 2 only)");
    assert_eq!(bps.as_slice(), want.branch_points);
    let want_segs: Vec<OwnedSegment> = want.segments.iter().map(OwnedSegment::from).collect();
    assert_eq!(segs, want_segs, "geometry == the reference decode");
    // Exactly the live geometry (+ alignment padding), not ~2x churn.
    assert!(used >= counts.arena_bytes() && used <= counts.arena_bytes() + 8, "used {used}");
    // On the C6 (32-bit pointers, StoredSegment = 24 B) this shape is
    // 16·27 + 24·51 + 12·206 = 4,128 B; a 64-bit host's segments are 32 B.
    let seg = core::mem::size_of::<StoredSegment<'static>>();
    assert_eq!(used, 16 * 27 + seg * 51 + 12 * 206, "exact for this shape");
    assert_eq!(16 * 27 + 24 * 51 + 12 * 206, 4_128);
}

#[test]
fn the_field_scan_now_fits_even_the_old_8kb_arena() {
    let (geom, used, _) = stream_topology(&field_scan_frame(), 8 * 1024);
    assert!(geom.is_ok(), "8 KB fits it once the decode is exact-size ({used} B used)");
}

#[test]
fn exact_size_decode_matches_the_reference_over_random_shapes() {
    // Deterministic LCG: uneven segments (incl. empty polylines), branch-point
    // and LED counts, compared field-for-field with the arena decoder.
    let mut s: u64 = 0x5eed_1234;
    let mut next = |m: u64| {
        s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((s >> 33) % m) as usize
    };
    for _ in 0..60 {
        let n_seg = next(40);
        let pts: Vec<usize> = (0..n_seg).map(|_| next(9)).collect();
        let n_branch = next(30);
        let n_leds = next(300);
        let frame = submit_topology_frame_shaped(n_leds, &pts, n_branch);
        let mut rbuf = vec![0u8; 128 * 1024];
        let rarena = Arena::new(&mut rbuf);
        let want = decode_submit_topology(frame.as_slice(), frame.len(), &rarena).expect("reference");
        let (geom, used, n_assoc) = stream_topology(&frame, 32 * 1024);
        let (bps, segs) = geom.expect("decodes");
        assert_eq!(bps.as_slice(), want.branch_points);
        let want_segs: Vec<OwnedSegment> = want.segments.iter().map(OwnedSegment::from).collect();
        assert_eq!(segs, want_segs, "shape {pts:?}");
        assert_eq!(n_assoc, want.associations.len());
        let c = TopoCounts { branch_points: n_branch, segments: n_seg, vertices: pts.iter().sum() };
        assert!(used <= c.arena_bytes() + 8, "used {used} vs {}", c.arena_bytes());
    }
}

#[test]
fn a_topology_too_big_for_the_arena_is_arena_full_not_a_panic() {
    // 1,000 vertices = 12 KB of vertices alone: over a 12 KB arena.
    let frame = submit_topology_frame_shaped(16, &vec![10; 100], 4);
    let (geom, _, n_assoc) = stream_topology(&frame, 12 * 1024);
    assert!(matches!(geom, Err(StoreError::ArenaFull)), "{geom:?}");
    assert_eq!(n_assoc, 0, "rejected before any association is streamed");
}

#[test]
fn dump_src_matches_the_slice_dump() {
    // get_stored_map reconstructs the bundle from the render caches via the
    // accessor dump; assert it's byte-identical to the slice dump for the same
    // data (LEDs + associations via for_each callbacks).
    let mut buf = vec![0u8; 64 * 1024];
    let arena = Arena::new(&mut buf);
    let mframe = submit_map_frame(150);
    let map = decode_submit_map(mframe.as_slice(), mframe.len(), &arena).expect("map");
    let tframe = submit_topology_frame(150, 12, 20, 12);
    let topo = decode_submit_topology(tframe.as_slice(), tframe.len(), &arena).expect("topo");

    let led_each = |f: &mut dyn FnMut(u32, [f32; 3])| {
        for l in map.leds {
            f(l.id, l.xyz);
        }
    };
    let unmapped_each = |_: &mut dyn FnMut(u32)| {};
    let msrc = ledmapper_store::dump::MapSrc {
        map_id: map.map_id.as_str(),
        led_count: map.led_count,
        led_each: &led_each,
        unmapped_each: &unmapped_each,
    };
    let assoc_each = |f: &mut dyn FnMut(u32, u32, f32, f32)| {
        for a in topo.associations {
            f(a.led_id, a.segment_id, a.foot_arclength, a.d_perp);
        }
    };
    let tsrc = ledmapper_store::dump::TopoSrc {
        map_id: topo.map_id.as_str(),
        branch_points: topo.branch_points,
        segments: topo.segments,
        assoc_each: &assoc_each,
    };
    let want_len = ledmapper_store::dump::bundle_len(&map, Some(&topo));
    let got_len = ledmapper_store::dump::bundle_len_src(&msrc, Some(&tsrc), None);
    assert_eq!(got_len, want_len, "src bundle_len == slice bundle_len");

    let mut a = vec![0u8; want_len];
    let mut b = vec![0u8; want_len];
    ledmapper_store::dump::encode_bundle_window(&map, Some(&topo), 0, &mut a);
    ledmapper_store::dump::encode_bundle_window_src(&msrc, Some(&tsrc), None, 0, &mut b);
    assert_eq!(a, b, "src dump == slice dump, byte-for-byte");
}

#[test]
fn block_reader_decodes_a_frame_fed_in_small_blocks() {
    // The flash-streaming decode path: pull the frame one small block at a time
    // (a whole submit_map never resident) — 100-byte blocks straddle varints,
    // doubles, and LedEntry boundaries, the same way LittleFS block reads do.
    let frame = submit_map_frame(150);
    let mut buf = vec![0u8; 16 * 1024];
    let arena = Arena::new(&mut buf);
    let mut pos = 0usize;
    let mut block = [0u8; 100];
    let reader = BlockReader::new(&mut block, |b: &mut [u8]| {
        let n = (frame.len() - pos).min(b.len());
        b[..n].copy_from_slice(&frame[pos..pos + n]);
        pos += n;
        n
    });
    let map = decode_submit_map(reader, frame.len(), &arena).expect("streams + decodes");
    assert_eq!(map.map_id.as_str(), "m-test");
    assert_eq!(map.led_count, 150);
    assert_eq!(map.leds.len(), 150);
    assert_eq!(map.leds[149].id, 149);
    assert_eq!(map.leds[0], StoredLed { id: 0, xyz: [0.0; 3] });
}

#[test]
fn parse_upload_chunk_classifies_and_guards() {
    // A real submit_map frame is well-formed protobuf but not an upload_chunk.
    let not_chunk = submit_map_frame(1);
    assert_eq!(parse_upload_chunk(&not_chunk), Ok(None));
    // A truncated window (payload length prefix says more than is present).
    let mut wire = upload_chunk_frame(1, 0, true, pb::UploadChunk_::Kind::Map, &[1, 2, 3, 4]);
    wire.truncate(wire.len() - 2);
    assert_eq!(parse_upload_chunk(&wire), Err(StoreError::Decode));
}

#[test]
fn parse_upload_chunk_reads_the_frame_total() {
    // An older app sends no total: 0. A newer one names the whole frame's length on
    // the first window, so the player can take one block of exactly that size.
    let old = upload_chunk_frame(7, 0, false, pb::UploadChunk_::Kind::Effect, &[9; 32]);
    assert_eq!(parse_upload_chunk(&old).unwrap().unwrap().total, 0);
    let mut c = pb::UploadChunk::default();
    c.r#upload_id = 7;
    c.r#kind = pb::UploadChunk_::Kind::Effect;
    c.r#payload.extend_from_slice(&[9; 32]).unwrap();
    c.r#total = 1990;
    let new = encode_client(pb::ClientMessage_::Msg::UploadChunk(c));
    let v = parse_upload_chunk(&new).unwrap().unwrap();
    assert_eq!((v.upload_id, v.total, v.payload.len()), (7, 1990, 32));
}

#[test]
fn oom_at_capacity_plus_one_is_clean_and_rolls_back() {
    // Arena sized for exactly 512 stored LEDs.
    let led_size = core::mem::size_of::<StoredLed>();
    let mut buf = vec![0u8; 512 * led_size];
    let mut arena = Arena::new(&mut buf);

    // Capacity: a 512-LED map fits exactly.
    {
        let frame = submit_map_frame(512);
        let segs = chunks(&frame, 4096);
        let map =
            decode_submit_map(ChunkedReader::new(&segs), frame.len(), &arena).expect("fits");
        assert_eq!(map.leds.len(), 512);
        assert_eq!(arena.used(), arena.capacity());
    }
    arena.reset();

    // Capacity + 1: deterministic ArenaFull the moment the header asks for
    // more than fits — no partial state, no panic.
    let cp = arena.checkpoint();
    {
        let frame = submit_map_frame(513);
        let segs = chunks(&frame, 4096);
        let err = decode_submit_map(ChunkedReader::new(&segs), frame.len(), &arena)
            .expect_err("must not fit");
        assert_eq!(err, StoreError::ArenaFull);
    }
    // Roll back the failed upload; the arena is fully usable again.
    arena.reset_to(cp);
    assert_eq!(arena.used(), 0);
    let frame = submit_map_frame(16);
    let segs = chunks(&frame, 64);
    let map = decode_submit_map(ChunkedReader::new(&segs), frame.len(), &arena)
        .expect("small map decodes after rollback");
    assert_eq!(map.leds.len(), 16);
}

#[test]
fn leds_without_a_preceding_count_are_malformed() {
    // led_count = 0 encodes as ABSENT (proto3 implicit), so a map with LEDs
    // but no count exercises the "header must size the region" contract.
    let mut map = Box::new(pb::OutputMap::default());
    map.r#map_id = "m-bad".parse().unwrap();
    let mut led = pb::LedEntry::default();
    led.r#id = 1;
    map.r#leds.push(led).unwrap();
    let mut submit = pb::SubmitMap::default();
    submit.set_map(*map);
    let frame = encode_client(pb::ClientMessage_::Msg::SubmitMap(submit));

    let mut buf = vec![0u8; 4096];
    let arena = Arena::new(&mut buf);
    let segs = chunks(&frame, 4096);
    let err = decode_submit_map(ChunkedReader::new(&segs), frame.len(), &arena).unwrap_err();
    assert!(matches!(err, StoreError::Malformed(_)), "got {err:?}");
}

#[test]
fn golden_topology_frame_decodes_into_the_arena() {
    let frame = golden_client_frames()
        .into_iter()
        .find(|f| envelope_arm(f) == Some(ARM_SUBMIT_TOPOLOGY))
        .expect("golden has a submit_topology frame");

    let mut buf = vec![0u8; 8192];
    let arena = Arena::new(&mut buf);
    let segs = chunks(&frame, 7);
    let topo = decode_submit_topology(ChunkedReader::new(&segs), frame.len(), &arena)
        .expect("golden decodes");

    // Values from pi/server/server/proto_examples.py TOPOLOGY.
    assert_eq!(topo.map_id.as_str(), "m-1");
    assert_eq!(topo.branch_points.len(), 1);
    assert_eq!(topo.branch_points[0].id, 0);
    assert!((topo.branch_points[0].xyz[1] - 0.1).abs() < 1e-6);
    assert_eq!(topo.segments.len(), 1);
    let seg = &topo.segments[0];
    assert_eq!((seg.a, seg.b), (0, -1));
    assert_eq!(seg.length, 1.0);
    assert_eq!(seg.polyline.len(), 3);
    assert!((seg.polyline[2][0] - 0.5).abs() < 1e-6);
    assert!((seg.polyline[2][1] - 0.6).abs() < 1e-6);
    assert_eq!(topo.associations.len(), 1);
    assert!((topo.associations[0].foot_arclength - 0.25).abs() < 1e-6);
    assert!((topo.associations[0].d_perp - 0.003).abs() < 1e-6);
}

#[test]
fn large_topology_fits_the_firmware_arena() {
    // The firmware's real budget (player_app/ffi.rs ARENA_BYTES): map AND
    // topology share ONE 16 KB arena, decoded like the transport does — map
    // first, then a checkpoint, then topology appended (FUG-74). A ~150-LED
    // scan's LIVE footprint is ~10 KB and fits comfortably; it only overflowed
    // because the growable topology lists reallocated-and-leaked while growing.
    const ARENA_BYTES: usize = 16 * 1024;
    let mut buf = vec![0u8; ARENA_BYTES];
    let arena = Arena::new(&mut buf);

    let map_frame = submit_map_frame(150);
    {
        let segs = chunks(&map_frame, 512);
        let map = decode_submit_map(ChunkedReader::new(&segs), map_frame.len(), &arena)
            .expect("150-LED map fits");
        assert_eq!(map.leds.len(), 150);
    }

    // Topology appended after the map (mirrors handle_topology_upload): 150
    // associations, 12 segments × 20 polyline points, 12 branch points.
    let topo_frame = submit_topology_frame(150, 12, 20, 12);
    let cp = arena.checkpoint();
    {
        let segs = chunks(&topo_frame, 512);
        let topo = decode_submit_topology(ChunkedReader::new(&segs), topo_frame.len(), &arena)
            .expect("150-LED topology must fit the 16 KB arena beside its map");
        assert_eq!(topo.associations.len(), 150);
        assert_eq!(topo.segments.len(), 12);
        assert_eq!(topo.segments[0].polyline.len(), 20);
        assert_eq!(topo.branch_points.len(), 12);
    }
    let _ = cp;
    // Live map + topology together stay well under the arena cap — the failure
    // was churn, not size.
    assert!(
        arena.used() < ARENA_BYTES,
        "map+topology live footprint {} must fit {}",
        arena.used(),
        ARENA_BYTES
    );
}

// -- persistence (the NVS model) ---------------------------------------------

struct InMemoryBlobStore(HashMap<String, Vec<u8>>);

impl BlobStore for InMemoryBlobStore {
    type Error = core::convert::Infallible;

    fn save(&mut self, key: &str, blob: &[u8]) -> Result<(), Self::Error> {
        self.0.insert(key.to_string(), blob.to_vec());
        Ok(())
    }

    fn with_blob<T>(&self, key: &str, f: impl FnOnce(&[u8]) -> T) -> Result<Option<T>, Self::Error> {
        Ok(self.0.get(key).map(|b| f(b)))
    }
}

#[test]
fn persisted_blob_reloads_through_the_same_decode_path() {
    let frame = submit_map_frame(64);
    let mut buf = vec![0u8; 8192];
    let arena = Arena::new(&mut buf);
    let segs = chunks(&frame, 128);
    let map = decode_submit_map(ChunkedReader::new(&segs), frame.len(), &arena).unwrap();

    // Persist the UPLOAD BYTES opaquely, keyed by the decoded map id.
    let mut nvs = InMemoryBlobStore(HashMap::new());
    nvs.save(map.map_id.as_str(), &frame).unwrap();
    let first: Vec<StoredLed> = map.leds.to_vec();
    drop(map);

    // "Reboot": fresh arena, reload via the SAME decoder.
    let mut buf2 = vec![0u8; 8192];
    let arena2 = Arena::new(&mut buf2);
    let reloaded = nvs
        .with_blob("m-test", |blob| {
            let segs: Vec<&[u8]> = blob.chunks(96).collect();
            decode_submit_map(ChunkedReader::new(&segs), blob.len(), &arena2)
                .map(|m| (m.led_count, m.leds.to_vec()))
        })
        .unwrap()
        .expect("blob exists")
        .expect("reload decodes");
    assert_eq!(reloaded.0, 64);
    assert_eq!(reloaded.1, first);

    // The reload re-runs the OOM check: a shrunken arena refuses cleanly.
    let mut tiny = vec![0u8; 64];
    let tiny_arena = Arena::new(&mut tiny);
    let err = nvs
        .with_blob("m-test", |blob| {
            let segs: Vec<&[u8]> = blob.chunks(96).collect();
            decode_submit_map(ChunkedReader::new(&segs), blob.len(), &tiny_arena).err()
        })
        .unwrap()
        .flatten()
        .expect("must refuse");
    assert_eq!(err, StoreError::ArenaFull);
}

#[test]
fn envelope_arm_routes_the_golden_frames() {
    // Wrong-arm frames are refused by the upload decoders, and the peek
    // helper routes every golden frame somewhere sensible.
    let mut saw_map = false;
    for frame in golden_client_frames() {
        let arm = envelope_arm(&frame).expect("every golden frame has an arm");
        if arm == ARM_SUBMIT_MAP {
            saw_map = true;
        } else {
            let mut buf = vec![0u8; 1024];
            let arena = Arena::new(&mut buf);
            let segs = [&frame[..]];
            let err = decode_submit_map(ChunkedReader::new(&segs), frame.len(), &arena)
                .expect_err("non-upload arms must be refused");
            assert!(matches!(err, StoreError::Malformed(_)));
        }
    }
    assert!(saw_map);
}

// -- MappingBundle dump (re-encode stored map+topology) ---------------------

#[test]
fn dump_reencodes_a_bundle_the_generated_decoder_accepts() {
    use ledmapper_store::{
        dump, StoredAssociation, StoredBranchPoint, StoredMap, StoredSegment, StoredTopology, Str64,
    };
    use micropb::{MessageDecode, PbDecoder};

    let mut map_id = Str64::new();
    map_id.push_str("dump-1").unwrap();

    let leds = [
        StoredLed { id: 0, xyz: [0.0, 0.0, 0.0] },
        StoredLed { id: 1, xyz: [0.05, 0.0, 0.0] },
        StoredLed { id: 2, xyz: [0.1, 0.02, -0.01] },
    ];
    let map = StoredMap { map_id: map_id.clone(), led_count: 3, leds: &leds };

    let bps = [StoredBranchPoint { id: 0, xyz: [0.05, 0.0, 0.0] }];
    let poly0: [[f32; 3]; 2] = [[0.0, 0.0, 0.0], [0.05, 0.0, 0.0]];
    let poly1: [[f32; 3]; 2] = [[0.05, 0.0, 0.0], [0.1, 0.02, -0.01]];
    let segs = [
        StoredSegment { id: 0, a: -1, b: 0, length: 0.05, polyline: &poly0 },
        StoredSegment { id: 1, a: 0, b: -1, length: 0.0559, polyline: &poly1 },
    ];
    let assoc = [
        StoredAssociation { led_id: 0, segment_id: 0, foot_arclength: 0.0, d_perp: 0.0 },
        StoredAssociation { led_id: 1, segment_id: 0, foot_arclength: 0.05, d_perp: 0.0 },
        StoredAssociation { led_id: 2, segment_id: 1, foot_arclength: 0.0559, d_perp: 0.01 },
    ];
    let topo =
        StoredTopology { map_id, branch_points: &bps, segments: &segs, associations: &assoc };

    let total = dump::bundle_len(&map, Some(&topo));
    let mut full = vec![0u8; total];
    assert_eq!(dump::encode_bundle_window(&map, Some(&topo), 0, &mut full), total);

    // Windowing: 5-byte slices concatenate to exactly the full encode.
    let mut streamed = Vec::new();
    let mut off = 0;
    while off < total {
        let mut buf = [0u8; 5];
        let got = dump::encode_bundle_window(&map, Some(&topo), off, &mut buf);
        assert!(got > 0 && got <= 5);
        streamed.extend_from_slice(&buf[..got]);
        off += got;
    }
    assert_eq!(streamed, full, "windowed encode == full encode");

    // The generated (host) decoder round-trips every field.
    let mut bundle = pb::MappingBundle::default();
    let mut dec = PbDecoder::new(full.as_slice());
    bundle.decode(&mut dec, full.len()).expect("bundle decodes");
    assert_eq!(bundle.r#map.r#map_id.as_str(), "dump-1");
    assert_eq!(bundle.r#map.r#led_count, 3);
    assert_eq!(bundle.r#map.r#leds.len(), 3);
    assert_eq!(bundle.r#map.r#leds[2].r#id, 2);
    assert_eq!(bundle.r#map.r#leds[2].r#xyz[0], 0.1_f32 as f64);
    assert_eq!(bundle.r#topology.r#segments.len(), 2);
    assert_eq!(bundle.r#topology.r#segments[0].r#a, -1);
    assert_eq!(bundle.r#topology.r#segments[1].r#a, 0);
    assert_eq!(bundle.r#topology.r#segments[1].r#polyline.len(), 2);
    assert_eq!(bundle.r#topology.r#associations.len(), 3);
    assert_eq!(bundle.r#topology.r#associations[2].r#segment_id, 1);
    assert_eq!(bundle.r#topology.r#associations[2].r#d_perp, 0.01_f32 as f64);
    assert_eq!(bundle.r#topology.r#branch_points.len(), 1);
}
