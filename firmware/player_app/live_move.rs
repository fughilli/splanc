//! Which client frames are LIVE MOVES, whose replies are best-effort (C8, ctrldrop).
//!
//! Shared by the player's ffi.rs and the P4 front end's relay_ffi.rs (the two gateways).
//!
//! A live move is one step of a knob being turned (docs/design/live-control.md): a
//! `set_uniforms` with a live-control `seq` and `commit: false`, or a `set_crossfade` with
//! a `seq` (runtime only, never persisted). The app keeps at most a couple in flight and
//! frees a slot itself 100 ms after sending (web/src/net/liveControl.ts), so nothing waits
//! on the reply: its ControlAck, an error, or, sent to the whole mesh as a fire-and-forget
//! `mesh_send` (`want_reply: false`, web/src/net/mesh.ts wrapForMesh), the gateway's
//! MESH_SEND_BUSY refusal. Such a reply may be DROPPED when the TLS send window is full
//! (lm_ws_reply_droppable) instead of blocking loopTask in tls_write_all, which under a
//! drag left the mesh and the receive path unserviced for hundreds of ms and could hit the
//! 3 s no-ACK close of the phone's control socket.
//!
//! Everything else stays must-deliver: a commit (`commit: true` or unset), a `mesh_send`
//! that asks for a reply (the app awaits its result), and every other arm.

use ledmapper_view::ledmapper::v1 as pv;
use pv::client_message::Msg as CArm;

fn arm(frame: &[u8]) -> Option<CArm<'_>> {
    pv::ClientMessageView::parse(frame).ok()?.msg()
}

/// A live move sent to this fixture alone.
fn direct(a: &CArm<'_>) -> bool {
    match a {
        CArm::SetUniforms(m) => m.seq() != 0 && m.commit() == Some(false),
        CArm::SetCrossfade(m) => m.seq() != 0,
        _ => false,
    }
}

/// ClientMessage arms a live move can come in: set_uniforms, set_crossfade, mesh_send.
const ARM_SET_UNIFORMS: u64 = 23;
const ARM_SET_CROSSFADE: u64 = 39;
const ARM_MESH_SEND: u64 = 99;

/// The field number of the frame's first key: a cheap look before the view parses it
/// (every reply of the gateway asks this, an upload window's too).
fn first_field(frame: &[u8]) -> Option<u64> {
    let mut v = 0u64;
    for (i, &b) in frame.iter().take(5).enumerate() {
        v |= u64::from(b & 0x7f) << (7 * i);
        if b & 0x80 == 0 {
            return Some(v >> 3);
        }
    }
    None
}

/// Whether `frame` is a live move, directly or as the inner of a fire-and-forget
/// `mesh_send` (one level: a mesh_send inside a mesh_send is not one).
pub fn is_live_move(frame: &[u8]) -> bool {
    if !matches!(first_field(frame), Some(ARM_SET_UNIFORMS | ARM_SET_CROSSFADE | ARM_MESH_SEND)) {
        return false;
    }
    match arm(frame) {
        Some(CArm::MeshSend(s)) => !s.want_reply() && arm(s.inner()).is_some_and(|a| direct(&a)),
        Some(a) => direct(&a),
        None => false,
    }
}

/// C ABI of [`is_live_move`] for the gateways' lm_ws_reply_droppable.
///
/// # Safety
/// `data` must point to `len` readable bytes (or be null).
#[no_mangle]
pub unsafe extern "C" fn lm_live_move(data: *const u8, len: usize) -> bool {
    if data.is_null() || len == 0 {
        return false;
    }
    is_live_move(core::slice::from_raw_parts(data, len))
}
