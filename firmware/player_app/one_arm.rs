//! What a client message is, decided in one place for every image (the player's ffi.rs and the C6
//! front end's relay_ffi.rs). A `ClientMessage` is one oneof: every client sends exactly one arm,
//! length-delimited, and nothing else. Anything else is
//! answered with `bad_message` where
//! it comes in ([`lm_kiosk_gate`](super::kiosk_ffi::lm_kiosk_gate), relay_main.cpp `handle()`)
//! and where the player core reads it. The mesh has the same rule for what it relays
//! (splanc_mesh::gateway::client_arm).

/// The frame's arm, if the frame is exactly one arm from its first byte to its last.
pub fn one_arm(frame: &[u8]) -> Option<u32> {
    let mut at = 0usize;
    let mut varint = || {
        let mut v = 0u64;
        for shift in (0..64).step_by(7) {
            let b = *frame.get(at)?;
            at += 1;
            v |= u64::from(b & 0x7f) << shift;
            if b & 0x80 == 0 {
                return Some(v);
            }
        }
        None
    };
    let key = varint()?;
    let len = varint()?;
    let arm = u32::try_from(key >> 3).ok()?;
    // (protobuf's field numbers end at 2^29 - 1.)
    (key & 7 == 2 && arm != 0 && arm < 1 << 29 && len == (frame.len() - at) as u64).then_some(arm)
}

/// [`one_arm`] for C: the arm, or -1.
///
/// # Safety
/// `data` readable for `len` (or null).
#[no_mangle]
pub unsafe extern "C" fn lm_one_arm(data: *const u8, len: usize) -> i32 {
    if data.is_null() {
        return -1;
    }
    one_arm(core::slice::from_raw_parts(data, len)).map_or(-1, |a| a as i32)
}

const ARM_GET_MESH: u32 = 100;
const ARM_MESH_ADMIN: u32 = 101;
const OP_PROVISION: u32 = 1;
const OP_LEAVE: u32 = 5;

/// What the way out of an old mesh needs (docs/design/mesh.md "The way out"): reading the mesh's
/// state, leaving it, adding the lamp to another. A locked kiosk lets these through while the
/// way out is open, and nothing else; its lock stays.
pub fn way_out_ask(frame: &[u8]) -> bool {
    match one_arm(frame) {
        Some(ARM_GET_MESH) => true,
        Some(ARM_MESH_ADMIN) => {
            // (Exactly one arm: the first byte ending a varint ends the key, the next the length.)
            let mut ends = frame.iter().enumerate().filter(|(_, b)| **b & 0x80 == 0).map(|(i, _)| i + 1);
            let at = ends.nth(1).unwrap_or(frame.len());
            matches!(one_arm(&frame[at..]), Some(OP_PROVISION | OP_LEAVE))
        }
        _ => false,
    }
}

/// [`way_out_ask`] for C.
///
/// # Safety
/// `data` readable for `len` (or null).
#[no_mangle]
pub unsafe extern "C" fn lm_way_out_ask(data: *const u8, len: usize) -> bool {
    !data.is_null() && way_out_ask(core::slice::from_raw_parts(data, len))
}
