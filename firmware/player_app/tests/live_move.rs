//! lm_live_move (live_move.rs, C8): which replies a gateway may drop on a full TLS send
//! window. Built twice, against the player's ffi (`ffi` = :player_ffi_host, the C6 player
//! as a mesh gateway) and the P4 front end's relay ffi (`ffi` = :relay_ffi_host).

use ffi::lm_live_move;

fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn uint(out: &mut Vec<u8>, field: u32, v: u64) {
    varint(out, (field as u64) << 3);
    varint(out, v);
}

fn bytes(out: &mut Vec<u8>, field: u32, b: &[u8]) {
    varint(out, ((field as u64) << 3) | 2);
    varint(out, b.len() as u64);
    out.extend_from_slice(b);
}

/// `ClientMessage{<arm>: body}`.
fn client(arm: u32, body: &[u8]) -> Vec<u8> {
    let mut f = Vec::new();
    bytes(&mut f, arm, body);
    f
}

const SET_UNIFORMS: u32 = 23;
const SET_CROSSFADE: u32 = 39;
const SET_EFFECT: u32 = 22;
const SUBMIT_EFFECT: u32 = 21;
const BLEND_KEYPOINTS: u32 = 44;
const MESH_SEND: u32 = 99;

/// A set_uniforms moving slot 3 to 0.5: `seq` 0 = none, `commit` None = unset.
fn set_uniforms(seq: u32, commit: Option<bool>) -> Vec<u8> {
    let mut uv = Vec::new();
    uint(&mut uv, 1, 3);
    bytes(&mut uv, 2, &0.5f32.to_le_bytes());
    let mut m = Vec::new();
    bytes(&mut m, 1, &uv);
    if let Some(c) = commit {
        uint(&mut m, 2, c as u64);
    }
    if seq != 0 {
        uint(&mut m, 4, seq as u64);
    }
    client(SET_UNIFORMS, &m)
}

fn set_crossfade(seq: u32) -> Vec<u8> {
    let mut m = Vec::new();
    varint(&mut m, 1 << 3 | 1); // position: double
    m.extend_from_slice(&0.25f64.to_le_bytes());
    if seq != 0 {
        uint(&mut m, 3, seq as u64);
    }
    client(SET_CROSSFADE, &m)
}

/// The app's whole-mesh wrap (web/src/net/mesh.ts wrapForMesh): op_id 0, every member.
fn mesh_send(inner: &[u8], want_reply: bool) -> Vec<u8> {
    let mut m = Vec::new();
    bytes(&mut m, 2, &[]);
    bytes(&mut m, 3, inner);
    if want_reply {
        uint(&mut m, 4, 1);
    }
    client(MESH_SEND, &m)
}

fn live(f: &[u8]) -> bool {
    unsafe { lm_live_move(f.as_ptr(), f.len()) }
}

#[test]
fn a_live_move_sent_directly() {
    // The live channel: seq'd, uncommitted.
    assert!(live(&set_uniforms(7, Some(false))));
    assert!(live(&set_crossfade(9)));
}

#[test]
fn a_live_move_through_the_mesh_gateway() {
    // The app's fire-and-forget whole-mesh slider batch: its ack and its MESH_SEND_BUSY
    // refusal are best-effort.
    assert!(live(&mesh_send(&set_uniforms(7, Some(false)), false)));
    assert!(live(&mesh_send(&set_crossfade(9), false)));
}

#[test]
fn a_commit_or_a_legacy_set_stays_must_deliver() {
    assert!(!live(&set_uniforms(7, Some(true))), "a seq'd commit");
    assert!(!live(&set_uniforms(7, None)), "commit unset persists");
    assert!(!live(&set_uniforms(0, Some(false))), "no seq: not the live channel");
    assert!(!live(&set_uniforms(0, None)), "legacy set_uniforms");
    assert!(!live(&set_crossfade(0)), "legacy set_crossfade (welcome reply)");
    assert!(!live(&mesh_send(&set_uniforms(7, Some(true)), true)), "the whole mesh's commit");
    assert!(!live(&mesh_send(&set_uniforms(7, None), false)));
}

#[test]
fn awaited_requests_stay_must_deliver() {
    // A mesh_send the app awaits (want_reply): its result or refusal must arrive.
    assert!(!live(&mesh_send(&set_uniforms(7, Some(false)), true)));
    // Effect loads, keypoint blends, anything else.
    let mut se = Vec::new();
    bytes(&mut se, 1, b"fx");
    assert!(!live(&client(SET_EFFECT, &se)));
    assert!(!live(&client(SUBMIT_EFFECT, &[])));
    assert!(!live(&mesh_send(&client(SET_EFFECT, &se), false)));
    assert!(!live(&client(BLEND_KEYPOINTS, &[])));
    assert!(!live(&client(1, &[])), "hello");
    // A mesh_send nested in a mesh_send is not a live move (one level only).
    assert!(!live(&mesh_send(&mesh_send(&set_uniforms(7, Some(false)), false), false)));
}

#[test]
fn garbage_is_not_a_live_move() {
    assert!(!live(&[]));
    assert!(!live(&[0xff, 0xff, 0xff]));
    assert!(!live(&[0xba, 0x01])); // a truncated set_uniforms
    assert!(!unsafe { lm_live_move(core::ptr::null(), 4) });
    // A mesh_send whose inner is garbage.
    assert!(!live(&mesh_send(&[0xff, 0xff], false)));
}
