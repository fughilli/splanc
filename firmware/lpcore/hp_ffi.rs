//! The HP-core side of the LP-core study bench: the same kernels as the LP image
//! (kernels.rs), exported for bench_main.cpp.
#![no_std]

#[no_mangle]
pub extern "C" fn lpb_spin(n: u32) -> u32 {
    lp_kernels::spin(n)
}

#[no_mangle]
pub extern "C" fn lpb_fusion(n: u32) -> u32 {
    lp_kernels::fusion(n)
}

/// # Safety
/// `out` must be valid for writes of 3*to bytes.
#[no_mangle]
pub unsafe extern "C" fn lpb_plasma(out: *mut u8, from: u32, to: u32, time: f32) {
    lp_kernels::plasma(out, from, to, time)
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}
