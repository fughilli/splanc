//! Mesh-pooled beat tracking (docs/design/beat-mesh.md): every fixture's microphone feeds
//! one beat clock the whole mesh renders.
//!
//! - [`oss`]: the audio front end's per-hop flux → a normalized one-byte onset strength.
//! - [`tracker`]: tempo (ACF comb with octave hysteresis) and phase (comb + PLL).
//! - [`pool`]: this node's stream + its neighbours' → lag- and SNR-aligned envelope → tracker.
//! - [`conductor`]: estimates → continuous piecewise-tempo segments on mesh time.
//! - [`render`]: segments → `audio_bpm` / `audio_beat_phase` / `audio_beat` / `audio_beat_conf`.
//! - [`wire`]: the `BEAT` port's messages.
//! - [`node`]: one fixture, leaderless: pooled evidence, a gossip-coupled oscillator.
//!
//! `no_std`, zero-dependency, no heap: a node is one ~8 KB struct (7 streams; ~5 KB with 1),
//! zero-initialisable in place. Hot loops are integer (the C6 and C3 have no FPU).

#![cfg_attr(not(test), no_std)]

pub mod conductor;
pub mod fmath;
pub mod fw;
pub mod node;
pub mod oss;
pub mod pool;
pub mod render;
pub mod tracker;
pub mod wire;

/// The audio front end's hop: 10 ms (the contract: `feed_onset` every hop, 100 Hz).
pub const HOP_US: i64 = 10_000;

pub use conductor::{Conductor, Seg};
pub use node::Node;
pub use pool::Pool;
pub use render::{BeatOut, Renderer};
pub use tracker::{Estimate, Scratch, Tracker};
