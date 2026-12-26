//! Scenes' model (docs/design/mesh-messaging.md §4): the wire form, the member's own entry
//! and the scenes file.

use ledmapper_schedule::scenes::{self, Entry, SceneError, SceneView, StoreError, FILE_CAP, MAX_NODES, MAX_SCENES};
use ledmapper_schedule::Writer;

fn entry(lamp_set: u8, nodes: &[u16], fx: &'static str, ms: u32) -> Entry<'static> {
    let mut n = [0u16; MAX_NODES];
    n[..nodes.len()].copy_from_slice(nodes);
    Entry { lamp_set, nodes: n, n_nodes: nodes.len() as u8, effect_id: fx.as_bytes(), transition_ms: ms, brightness: 0.0 }
}

fn scene(id: &str, entries: &[Entry]) -> Vec<u8> {
    let mut b = [0u8; 512];
    let mut w = Writer::new(&mut b);
    scenes::write_scene(&mut w, id.as_bytes(), b"Rock show", entries);
    let n = w.written();
    b[..n].to_vec()
}

/// The rock publishes, the rest follow: a node entry, a lamp set and "everyone else".
fn rock_show() -> Vec<u8> {
    scene("rock", &[entry(0, &[0x0102], "pub", 0), entry(3, &[], "glow", 2000), entry(0, &[], "follow", 1500)])
}

#[test]
fn a_member_takes_the_first_entry_that_names_it() {
    let b = rock_show();
    let v = SceneView::decode(&b).unwrap();
    assert_eq!((v.id, v.name, v.n_entries), (&b"rock"[..], &b"Rock show"[..], 3));
    // By node, before its lamp set.
    let (i, e) = v.own(0x0102, &[3]).unwrap();
    assert_eq!((i, e.effect_id), (0, &b"pub"[..]));
    // By lamp set.
    let (i, e) = v.own(0x0203, &[1, 3]).unwrap();
    assert_eq!((i, e.effect_id, e.transition_ms), (1, &b"glow"[..], 2000));
    // Everyone else; a lamp on no mesh too.
    assert_eq!(v.own(0x0304, &[]).unwrap().0, 2);
    assert_eq!(v.own(0, &[]).unwrap().0, 2);
    // A scene of named members only leaves the others alone.
    let b = scene("two", &[entry(0, &[7, 8], "a", 0)]);
    let v = SceneView::decode(&b).unwrap();
    assert!(v.own(9, &[]).is_none());
    assert!(v.own(0, &[]).is_none());
    assert_eq!(v.own(8, &[]).unwrap().1.effect_id, b"a");
}

#[test]
fn a_bad_scene_is_refused_whole() {
    assert_eq!(SceneView::decode(&scene("", &[entry(0, &[], "a", 0)])), Err(SceneError::BadField));
    assert_eq!(SceneView::decode(&scene("x", &[])), Err(SceneError::BadCount));
    let seven: Vec<Entry> = (0..7).map(|_| entry(0, &[], "a", 0)).collect();
    assert_eq!(SceneView::decode(&scene("x", &seven)), Err(SceneError::BadCount));
    assert_eq!(SceneView::decode(&scene("x", &[entry(0, &[], "a", 600_001)])), Err(SceneError::BadField));
    assert_eq!(SceneView::decode(&scene("x", &[entry(0, &[], "", 0)])), Err(SceneError::BadField));
    // A lamp set and nodes at once is ambiguous.
    assert_eq!(SceneView::decode(&scene("x", &[entry(2, &[5], "a", 0)])), Err(SceneError::BadField));
    let long = "0123456789012345678901234";
    assert_eq!(SceneView::decode(&scene(long, &[entry(0, &[], "a", 0)])), Err(SceneError::BadField));
    assert_eq!(SceneView::decode(&[0x0a, 0x05, b'a']), Err(SceneError::Malformed));
}

#[test]
fn packed_node_lists_decode() {
    // SceneEntry{nodes: [258, 515] packed, effect_id: "a"}; Scene{id: "p", entries: [it]}.
    let e = [0x12, 0x04, 0x82, 0x02, 0x83, 0x04, 0x1a, 0x01, b'a'];
    let mut b = vec![0x0a, 0x01, b'p', 0x1a, e.len() as u8];
    b.extend_from_slice(&e);
    let v = SceneView::decode(&b).unwrap();
    assert_eq!(v.own(0x0203, &[]).unwrap().1.effect_id, b"a");
    assert!(v.own(0x0204, &[]).is_none());
}

#[test]
fn the_file_keeps_scenes_and_the_current_one() {
    let mut a = [0u8; FILE_CAP];
    let mut b = [0u8; FILE_CAP];
    let n = scenes::store(&[], &rock_show(), &mut a).unwrap();
    assert_eq!(scenes::bodies(&a[..n]).count(), 1);
    assert_eq!(scenes::current(&a[..n]).id, b"");
    // Cued: the current scene and its anchor survive a store of another scene.
    let n = scenes::set_current(&a[..n], b"rock", 1_766_000_000_123, &mut b).unwrap();
    let calm = scene("calm", &[entry(0, &[], "glow", 0)]);
    let n = scenes::store(&b[..n], &calm, &mut a).unwrap();
    let c = scenes::current(&a[..n]);
    assert_eq!((c.id, c.anchor_ms), (&b"rock"[..], 1_766_000_000_123));
    assert_eq!(scenes::find(&a[..n], b"calm").unwrap().n_entries, 1);
    // Storing an id again replaces it in place.
    let calm2 = scene("calm", &[entry(0, &[], "glow", 0), entry(4, &[], "pub", 0)]);
    let n = scenes::store(&a[..n], &calm2, &mut b).unwrap();
    assert_eq!(scenes::bodies(&b[..n]).count(), 2);
    assert_eq!(scenes::find(&b[..n], b"calm").unwrap().n_entries, 2);
    // Deleting the current scene clears it; an unknown one is refused.
    let n = scenes::delete(&b[..n], b"rock", &mut a).unwrap();
    assert_eq!(scenes::current(&a[..n]).id, b"");
    assert_eq!(scenes::delete(&a[..n], b"rock", &mut b), Err(StoreError::NotFound));
}

#[test]
fn the_store_holds_eight_scenes_in_the_largest_file() {
    let mut a = vec![0u8; FILE_CAP];
    let mut b = vec![0u8; FILE_CAP];
    let mut n = 0;
    // The largest scenes the limit allows (190 bytes each), and the longest current id.
    for k in 0..MAX_SCENES {
        let id = format!("scene-{k}-{}", "x".repeat(24 - 8));
        let entries: Vec<Entry> =
            (0..6).map(|_| entry(0, &[0x1111, 0x2222], "effect-0123456789", 600_000)).collect();
        let mut s = scene(&id, &entries);
        assert!(s.len() <= scenes::MAX_SCENE + 40);
        // Trim to the limit by dropping entries until it fits.
        let mut k6 = 6;
        while s.len() > scenes::MAX_SCENE {
            k6 -= 1;
            s = scene(&id, &entries[..k6]);
        }
        n = scenes::store(&a[..n], &s, &mut b).unwrap();
        std::mem::swap(&mut a, &mut b);
    }
    let long_id = "y".repeat(24);
    let n2 = scenes::set_current(&a[..n], long_id.as_bytes(), 1, &mut b).unwrap();
    assert!(n2 <= FILE_CAP);
    assert_eq!(scenes::store(&b[..n2], &scene("ninth", &[entry(0, &[], "a", 0)]), &mut a), Err(StoreError::Full));
}

#[test]
fn a_scene_rule_round_trips() {
    use ledmapper_schedule::{Action, ActionKind, Rule, Str, When, WhenKind};
    let r = Rule {
        id: 9,
        enabled: true,
        label: Str::EMPTY,
        when: When { kind: WhenKind::LocalTime, minute_of_day: 1200, offset_min: 0, days_mask: 0x7f },
        action: Action::Scene { scene_id: Str::new("rock").unwrap() },
        block: 0,
    };
    let mut b = [0u8; 128];
    let mut w = Writer::new(&mut b);
    r.encode(&mut w);
    let n = w.written();
    let d = Rule::decode(&b[..n]).unwrap();
    assert_eq!(d, r);
    assert_eq!(d.action.kind(), ActionKind::Scene);
    assert!(ActionKind::Scene.is_state());
}
