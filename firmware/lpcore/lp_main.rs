//! The LP-core image of the LP-core study (docs/design/lp-core.md): a
//! bare-metal RV32IMAC program linked at the start of LP SRAM (lp.ld). It
//! serves the kernels in kernels.rs over a mailbox, timing each with mcycle.
//! Built twice (BUILD.bazel): `--cfg lp_fusion` (the sensor core's fusion) and
//! `--cfg lp_plasma` (an FX shading slice): each alone is what would ship.
#![no_std]
#![no_main]

use core::ptr::{addr_of_mut, read_volatile, write_volatile};
use lp_kernels::*;

// Vector table (0x80 B at the LP SRAM base; mtvec needs 256-B alignment) and the
// reset vector at +0x80, where the C6's LP core starts (no LP ROM on the C6).
core::arch::global_asm!(
    r#"
    .section .init.vector, "ax"
    .option norvc
    .rept 32
    j lp_trap
    .endr
    .section .text.vectors, "ax"
    .global lp_reset
lp_reset:
    la t0, __mtvec_base
    csrw mtvec, t0
    la sp, __stack_top
    call lp_main
1:  j 1b
lp_trap:
    j lp_trap
"#
);

#[link_section = ".shared"]
#[no_mangle]
static mut LP_MAILBOX: Mailbox = Mailbox {
    magic: 0,
    seq: 0,
    done: 0,
    cmd: 0,
    arg0: 0,
    arg1: 0,
    arg2: 0,
    ptr: 0,
    result: 0,
    cycles: 0,
    heartbeat: 0,
};

#[inline(always)]
fn mcycle() -> u32 {
    let c: u32;
    unsafe { core::arch::asm!("csrr {0}, mcycle", out(reg) c) };
    c
}

#[no_mangle]
pub extern "C" fn lp_main() -> ! {
    let m = unsafe { &mut *addr_of_mut!(LP_MAILBOX) };
    unsafe { write_volatile(&mut m.magic, MAGIC) };
    let mut seen = unsafe { read_volatile(&m.done) };
    let mut beat = 0u32;
    loop {
        let seq = unsafe { read_volatile(&m.seq) };
        if seq == seen {
            beat = beat.wrapping_add(1);
            unsafe { write_volatile(&mut m.heartbeat, beat) };
            continue;
        }
        core::sync::atomic::fence(core::sync::atomic::Ordering::Acquire);
        let (cmd, a0, a1, a2, ptr) = unsafe {
            (read_volatile(&m.cmd), read_volatile(&m.arg0), read_volatile(&m.arg1), read_volatile(&m.arg2), read_volatile(&m.ptr))
        };
        let c0 = mcycle();
        let r = match cmd {
            CMD_SPIN => spin(a0),
            #[cfg(lp_fusion)]
            CMD_FUSION => fusion(a0),
            #[cfg(lp_plasma)]
            CMD_PLASMA => {
                unsafe { plasma(ptr as *mut u8, a0, a1, f32::from_bits(a2)) };
                0
            }
            _ => 0xFFFF_FFFF,
        };
        let c = mcycle().wrapping_sub(c0);
        unsafe {
            write_volatile(&mut m.result, r);
            write_volatile(&mut m.cycles, c);
        }
        core::sync::atomic::fence(core::sync::atomic::Ordering::Release);
        unsafe { write_volatile(&mut m.done, seq) };
        seen = seq;
    }
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}
