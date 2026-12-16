//! LED groups on the device (docs/design/led-groups.md §2.6, §10.1): the validator
//! (`check_groups`) accepts every shared conformance case and computes the same
//! groups_hash the hosts do, and refuses each invalid case with the error the
//! hosts expect; the frame walk and the flash-backed bundle echo.

use base64::Engine;
use ledmapper_store::dump::{self, GroupsSrc, MapSrc};
use ledmapper_store::groups::{check_groups, fnv1a32, parse_submit_groups, path_ok, GroupsError, SubmitGroupsView};
use serde_json::Value;

const CASES: &[&str] = &[
    "radiolarian",
    "overlap",
    "implicit_parents",
    "empty_group",
    "missing_path",
    "single_led",
    "fragmented_2048",
    "deep4",
];

fn case(name: &str) -> Value {
    // LEDGROUPS_CASE: the runfiles path of one case; the others sit beside it.
    let one = std::env::var("LEDGROUPS_CASE").expect("LEDGROUPS_CASE");
    let dir = std::path::Path::new(&one).parent().unwrap().to_path_buf();
    let text = std::fs::read_to_string(dir.join(format!("{name}.json"))).expect("case file");
    serde_json::from_str(&text).expect("case json")
}

fn b64(v: &Value) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(v.as_str().unwrap()).unwrap()
}

fn varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

/// ClientMessage{ submit_groups(143) { groups(1) = body, clear(2) } }.
fn frame(body: Option<&[u8]>, clear: bool) -> Vec<u8> {
    let mut inner = Vec::new();
    if let Some(b) = body {
        inner.push(0x0a);
        varint(b.len() as u64, &mut inner);
        inner.extend_from_slice(b);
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

#[test]
fn every_conformance_case_is_accepted_with_the_hosts_hash() {
    for name in CASES {
        let c = case(name);
        let body = b64(&c["encoded"]);
        let led_count = c["led_count"].as_u64().unwrap() as u32;
        let map_id = c["groups"]["map_id"].as_str().unwrap();
        let info = check_groups(&body, led_count, map_id).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        assert_eq!(info.hash, c["groups_hash"].as_u64().unwrap() as u32, "{name}: groups_hash");
        assert_eq!(info.hash, fnv1a32(&body));
        assert_eq!(info.groups as usize, c["groups"]["groups"].as_array().unwrap().len(), "{name}");
        // One LED fewer and the last range no longer fits (every case uses its last LED or
        // less; the ones that reach it must be refused).
        let max_end = c["groups"]["groups"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|g| {
                let r: Vec<u64> = g["ranges"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()).collect();
                r.chunks(2).map(|p| p[0] + p[1]).collect::<Vec<_>>()
            })
            .max()
            .unwrap_or(0) as u32;
        if max_end > 0 {
            assert!(check_groups(&body, max_end, map_id).is_ok(), "{name}: fits exactly");
            assert_eq!(
                check_groups(&body, max_end - 1, map_id).map_err(|e| e.code()),
                Err("bad_groups"),
                "{name}: past the map"
            );
        }
        assert_eq!(check_groups(&body, led_count, "m-other"), Err(GroupsError::MapMismatch), "{name}");
    }
}

#[test]
fn every_invalid_case_is_refused_with_the_expected_error() {
    let cases = case("invalid");
    for c in cases.as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let body = b64(&c["encoded"]);
        let led_count = c["led_count"].as_u64().unwrap() as u32;
        let map_id = c["device_map_id"].as_str().unwrap();
        let got = check_groups(&body, led_count, map_id).map_err(|e| e.code());
        assert_eq!(got, Err(c["device_error"].as_str().unwrap()), "{name}");
    }
}

#[test]
fn malformed_bodies_are_bad_groups_never_a_panic() {
    let c = case("radiolarian");
    let body = b64(&c["encoded"]);
    // Every truncation and a byte flip at every position: an error or a (possibly
    // different) valid document, never a panic or an out-of-bounds read.
    for n in 0..body.len() {
        let _ = check_groups(&body[..n], 300, "m-ledgroups");
    }
    for i in 0..body.len() {
        for x in [0x00u8, 0x80, 0xff, 0x0a, 0x12] {
            let mut b = body.clone();
            b[i] = x;
            let _ = check_groups(&b, 300, "m-ledgroups");
        }
    }
    // Truncating inside the groups (after the map id) is bad_groups.
    assert_eq!(check_groups(&body[..body.len() - 1], 300, "m-ledgroups").map_err(|e| e.code()), Err("bad_groups"));
    // Ranges one value per field (unpacked) are accepted like packed ones.
    let mut unpacked = Vec::new();
    unpacked.extend_from_slice(&[0x0a, 0x01, b'm']);
    let mut g = vec![0x0a, 0x01, b'a'];
    g.extend_from_slice(&[0x10, 0x05, 0x10, 0x03]);
    unpacked.push(0x12);
    varint(g.len() as u64, &mut unpacked);
    unpacked.extend_from_slice(&g);
    assert_eq!(check_groups(&unpacked, 8, "m").unwrap().groups, 1);
    assert_eq!(check_groups(&unpacked, 7, "m").map_err(|e| e.code()), Err("bad_groups"));
}

#[test]
fn path_grammar() {
    for ok in ["tips", "tips.tip3", "core.face_12", "a.b.c.d", &"x".repeat(24)] {
        assert!(path_ok(ok.as_bytes()), "{ok}");
    }
    for bad in ["", "Tips", "a..b", ".a", "a.", "a.b.c.d.e", "a-b", "a b", &"x".repeat(25)] {
        assert!(!path_ok(bad.as_bytes()), "{bad}");
    }
    let p63 = format!("{}.{}.{}", "a".repeat(24), "b".repeat(24), "c".repeat(13));
    assert_eq!(p63.len(), 63);
    assert!(path_ok(p63.as_bytes()));
    let p64 = format!("{}.{}.{}", "a".repeat(24), "b".repeat(24), "c".repeat(14));
    assert!(!path_ok(p64.as_bytes()));
}

#[test]
fn the_submit_groups_frame_walk_finds_the_body() {
    let body = b64(&case("radiolarian")["encoded"]);
    let f = frame(Some(&body), false);
    let v = parse_submit_groups(&f).unwrap().unwrap();
    assert_eq!(&f[v.body_off..v.body_off + v.body_len], &body[..]);
    assert!(!v.clear);
    let c = frame(None, true);
    assert_eq!(parse_submit_groups(&c).unwrap(), Some(SubmitGroupsView { body_off: 0, body_len: 0, clear: true }));
    // Another arm: not ours.
    assert_eq!(parse_submit_groups(&[0x0a, 0x00]).unwrap(), None);
    // A frame cut short is malformed.
    assert!(parse_submit_groups(&f[..f.len() - 3]).is_err());
}

#[test]
fn the_bundle_echo_streams_the_groups_bytes_in_any_window() {
    let body = b64(&case("overlap")["encoded"]);
    let led_each = |f: &mut dyn FnMut(u32, [f32; 3])| {
        for i in 0..4u32 {
            f(i, [i as f32 * 0.1, 0.0, 0.0]);
        }
    };
    let unmapped_each = |_: &mut dyn FnMut(u32)| {};
    let msrc = MapSrc { map_id: "m-ledgroups", led_count: 4, led_each: &led_each, unmapped_each: &unmapped_each };
    let reads = std::cell::Cell::new(0usize);
    let read = |off: usize, buf: &mut [u8]| -> usize {
        reads.set(reads.get() + buf.len());
        let n = buf.len().min(body.len().saturating_sub(off));
        buf[..n].copy_from_slice(&body[off..off + n]);
        n
    };
    let gsrc = GroupsSrc { len: body.len(), read: &read };
    let without = dump::bundle_len_src(&msrc, None, None);
    let total = dump::bundle_len_src(&msrc, None, Some(&gsrc));
    let mut whole = vec![0u8; total];
    assert_eq!(dump::encode_bundle_window_src(&msrc, None, Some(&gsrc), 0, &mut whole), total);
    // The groups ride as MappingBundle field 3 (LEN) after the map, verbatim.
    let mut tail = vec![0x1a];
    varint(body.len() as u64, &mut tail);
    tail.extend_from_slice(&body);
    assert_eq!(&whole[without..], &tail[..]);
    assert_eq!(reads.get(), body.len(), "the whole window read exactly the groups once");
    // Any window size reassembles the same bytes, and reads only what it covers.
    for w in [1usize, 7, 40, 333, 1024] {
        let mut got = Vec::new();
        reads.set(0);
        while got.len() < total {
            let mut buf = vec![0u8; w];
            let n = dump::encode_bundle_window_src(&msrc, None, Some(&gsrc), got.len(), &mut buf);
            assert!(n > 0);
            got.extend_from_slice(&buf[..n]);
        }
        assert_eq!(got, whole, "window {w}");
        assert_eq!(reads.get(), body.len(), "window {w}: each groups byte read once");
    }
    // A failed read leaves zeros (the host sees a hash mismatch), never a panic.
    let bad = |_: usize, _: &mut [u8]| -> usize { 0 };
    let gbad = GroupsSrc { len: body.len(), read: &bad };
    let mut z = vec![0u8; total];
    dump::encode_bundle_window_src(&msrc, None, Some(&gbad), 0, &mut z);
    assert!(z[total - body.len()..].iter().all(|&b| b == 0));
}
