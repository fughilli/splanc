//! Rust side of the ESP32-C5 raw 802.11 test app (`c5raw.c`): the mesh backhaul's own
//! frame codec (`ledmapper_netstack::p2p`, the Splanc Public Action frame the C6 mesh
//! sends) behind three C entry points, so the 5 GHz measurements use byte-identical
//! frames to the 2.4 GHz backhaul. Built for riscv32imac-unknown-none-elf (the C6's
//! triple; the C5 core is the same ISA).
#![no_std]

use ledmapper_netstack::p2p;

/// Frame kind for the C5 link test (diagnostic range 0xF0..0xFF, never on a player image).
pub const KIND_C5_TEST: u8 = 0xF5;

/// Encode a Splanc Public Action frame (kind [`KIND_C5_TEST`]) into `out`. Returns its
/// length (no FCS), or 0 if `out` is too small.
///
/// # Safety
/// `da`/`sa` point at 6 bytes, `payload` at `len` bytes, `out` at `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn c5m_encode(
    da: *const u8,
    sa: *const u8,
    seq: u16,
    payload: *const u8,
    len: usize,
    out: *mut u8,
    cap: usize,
) -> usize {
    let da = &*(da as *const [u8; 6]);
    let sa = &*(sa as *const [u8; 6]);
    let payload = core::slice::from_raw_parts(payload, len);
    let out = core::slice::from_raw_parts_mut(out, cap);
    p2p::encode(da, sa, seq, KIND_C5_TEST, payload, out).unwrap_or(0)
}

/// Parse a received frame (MPDU, no FCS). For a Splanc frame of kind [`KIND_C5_TEST`]
/// writes the source MAC to `sa_out` and returns the payload offset; else returns -1.
///
/// # Safety
/// `f` points at `len` bytes, `sa_out` at 6 writable bytes.
#[no_mangle]
pub unsafe extern "C" fn c5m_parse(f: *const u8, len: usize, sa_out: *mut u8) -> i32 {
    let f = core::slice::from_raw_parts(f, len);
    match p2p::parse(f) {
        Some(p) if p.kind == KIND_C5_TEST => {
            core::ptr::copy_nonoverlapping(p.sa.as_ptr(), sa_out, 6);
            p2p::OVERHEAD as i32
        }
        _ => -1,
    }
}

/// The backhaul's airtime model for `bytes` (no FCS) at `rate_kbps`, µs: what the C6 mesh
/// paces on, printed next to the measured C5 airtime.
#[no_mangle]
pub extern "C" fn c5m_airtime_us(bytes: usize, rate_kbps: u32) -> u32 {
    p2p::airtime_us(bytes, rate_kbps)
}

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}
