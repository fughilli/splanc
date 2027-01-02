//! LED Mapper — Raspberry Pi player app (Rust).
//!
//! A native-Rust reimplementation of the Pi player that REUSES the firmware's
//! `ledmapper_player` protocol/effects core directly (as a crate dependency, no
//! FFI) and adds only the Pi platform layer: LED wire framing + render loop,
//! WS+TLS transport, and filesystem persistence. It is the aarch64/std sibling
//! of `firmware/player_app` (which is the same Rust core behind a C++ shell).
//!
//! Phase 1 is this wire-framing layer — a byte-exact port of the Python
//! `pi/led_driver/led_driver/{fpga_spi,spi}.py` it replaces, pinned by the same
//! encoder vectors.

pub mod artnet_cube;
pub mod clock;
pub mod fx;
// Linux-only: the GPIO v2 uAPI, SCHED_FIFO / affinity, clock_nanosleep (the MAX
// output thread, used by the `player` binary). player_host builds on macOS too.
#[cfg(target_os = "linux")]
pub mod gpio_cdev;
pub mod health;
pub mod http;
pub mod kept;
pub mod ota;
pub mod output;
#[cfg(target_os = "linux")]
pub mod pacing;
#[cfg(target_os = "linux")]
pub mod pipeline;
pub mod render;
#[cfg(target_os = "linux")]
pub mod rt;
pub mod schedule;
pub mod spi_retry;
pub mod server;
pub mod session;
pub mod triple;
pub mod udp_control;
pub mod wire;

pub use render::{render_colors, render_fpga, tick_fpga, RecordingSink, Sink};
pub use wire::{apa102, FpgaCodec, Rgb, GRB};
