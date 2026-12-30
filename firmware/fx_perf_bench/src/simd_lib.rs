//! FX SIMD bench for the ESP32-P4 (docs/design/p4-pie-simd.md).
//!
//! A radio-less P4 image (and the same engine on the host) that renders the
//! bench's effect corpus three ways over the same fixture and frames:
//!
//! - **scalar**: the fx_vm interpreter, one `shade()` per LED, exactly as the
//!   player's render loop calls it (the reference);
//! - **lanes**: the lane executor (`fx_vm::lanes`, 16 LEDs per pass) with its
//!   portable Rust kernels;
//! - **pie**: the same with the PIE (128-bit SIMD) assembly kernels the boot
//!   self-test verified on this chip.
//!
//! Each prints cycles (update, shade, per LED) and an FNV-1a digest over every
//! LED's RGB of every frame (`fxsb ...` lines). Digests equal across the three
//! modes (and equal to the host's, `simd_digest_test`) is the bit-exactness
//! gate; the cycles are the speedup. It also prices the output stage
//! (colour-correction LUT + brightness, the crossfade blend) and, through the
//! C++ side, the P4's PPA (2-D blend / fill / scale) on LED-sized buffers.
#![cfg_attr(not(test), no_std)]

#[cfg(test)]
mod simd_host_test;

pub mod fixture;
pub mod simd_bench;

mod effects_gen;
pub use effects_gen::EFFECTS;

/// One embedded effect, from gen_effects.rs (the same table fx_perf_bench uses).
pub struct EffectDesc {
    pub name: &'static str,
    /// 0 study, 1 agent, 2 valid, 3 micro, 4 user (the user's library).
    pub group: u8,
    pub leds: u16,
    pub opt: bool,
    pub fxb: &'static [u8],
    pub uniforms: &'static [(u8, &'static [f32])],
    pub err: &'static str,
    pub aot_ok: bool,
    pub aot_fxn: &'static [u8],
}

pub const GROUP_STUDY: u8 = 0;
pub const GROUP_AGENT: u8 = 1;
pub const GROUP_VALID: u8 = 2;
pub const GROUP_USER: u8 = 4;

#[cfg(all(target_arch = "riscv32", not(test)))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {
        core::hint::spin_loop();
    }
}
