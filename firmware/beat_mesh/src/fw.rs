//! Concrete nodes for the firmware: the generic [`Node`]'s code is instantiated here, in this
//! crate, built for size on the ESP images (`COLD_CRATE_RUSTC_FLAGS`). Used through the
//! generic type directly, the player's crate (built O3 for its render path) would
//! instantiate it instead, at ~10 % more flash for no audible gain.

use crate::node::{Node, Stats};
use crate::render::Renderer;

macro_rules! concrete {
    ($(#[$doc:meta])* $name:ident, $s:expr) => {
        $(#[$doc])*
        #[repr(transparent)]
        pub struct $name(pub Node<{ $s }>);

        impl $name {
            pub const STREAMS: usize = $s;

            /// # Safety
            /// `p` is valid for writes of a `Self`.
            #[inline(never)]
            pub unsafe fn init_in_place(p: *mut $name, me: u16) {
                Node::<{ $s }>::init_in_place(p as *mut Node<{ $s }>, me)
            }
            #[inline(never)]
            pub fn feed(&mut self, t: i64, onset: f32, low_flux: f32, level: f32) {
                self.0.feed(t, onset, low_flux, level)
            }
            #[inline(never)]
            pub fn rx(&mut self, now: i64, origin: u16, body: &[u8]) {
                self.0.rx(now, origin, body)
            }
            #[inline(never)]
            pub fn tick(&mut self, now: i64) {
                self.0.tick(now)
            }
            #[inline(never)]
            pub fn pop_tx(&mut self, out: &mut [u8]) -> Option<usize> {
                self.0.pop_tx(out)
            }
            #[inline(never)]
            pub fn clock_step(&mut self, delta_us: i64) {
                self.0.clock_step(delta_us)
            }
            pub fn set_id(&mut self, me: u16) {
                self.0.set_id(me)
            }
            pub fn set_mesh(&mut self, on: bool) {
                self.0.set_mesh(on)
            }
            pub fn renderer(&self) -> &Renderer {
                self.0.renderer()
            }
            pub fn stats(&self) -> Stats {
                self.0.stats
            }
        }
    };
}

concrete!(
    /// A mesh player's node: its own microphone + 6 neighbours' (C6).
    MeshNode,
    crate::pool::FW_STREAMS
);
concrete!(
    /// A node with no mesh: its own microphone alone (C3 badge, P4).
    SoloNode,
    1
);
concrete!(
    /// A node with no microphone (a mesh player without one): no onset pool and no
    /// tracker, so none of their code in the image. It hears its neighbours' beat models,
    /// joins their consensus and renders the agreed beat.
    FollowerNode,
    0
);
