//! FX peripheral bench for the ESP32-P4 (docs/design/p4-dual-core.md).
//!
//! A radio-less P4 image (and the same engine on the host) that prices what
//! the P4's hardware beyond PIE can do for the render loop. Today: shading
//! one frame on both HP cores (`fx_vm::smp`): each effect of the bench corpus
//! renders on core 0 alone (the player's lane path, #912) and on both cores
//! (16-LED batches from a shared counter), with cycles per LED and an FNV-1a
//! digest of every LED of every frame (`fxpb ...` lines). Equal digests are
//! the bit-exactness gate.
#![cfg_attr(not(test), no_std)]

#[cfg(test)]
mod periph_host_test;

pub mod fixture;
pub mod periph_bench;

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
