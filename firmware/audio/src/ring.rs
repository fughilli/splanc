//! A single-producer / single-consumer ring of hops: the capture task pushes,
//! the loop task drains. Atomic loads and stores only (no read-modify-write),
//! so it works on cores without the A extension's AMOs, like the rest of the
//! firmware's cross-task mailboxes.

use core::cell::UnsafeCell;
use core::sync::atomic::{AtomicU32, Ordering};

use crate::Hop;

pub struct HopRing<const N: usize> {
    head: AtomicU32,
    tail: AtomicU32,
    /// Hops dropped because the consumer fell behind (producer-owned).
    dropped: AtomicU32,
    buf: UnsafeCell<[Hop; N]>,
}

// SAFETY: one producer writes slots in [tail+N, head) only before publishing head,
// one consumer reads slots in [tail, head) only before publishing tail.
unsafe impl<const N: usize> Sync for HopRing<N> {}

impl<const N: usize> HopRing<N> {
    pub const fn new() -> Self {
        const Z: Hop = Hop {
            seq: 0,
            t_local_us: 0,
            t_valid: false,
            level: 0.0,
            peak: 0.0,
            bands: [0.0; crate::BANDS],
            onset: 0.0,
            flux: 0.0,
            low_flux: 0.0,
            level_dbfs: 0.0,
            peak_dbfs: 0.0,
            band_dbfs: [0.0; crate::BANDS],
            floor_dbfs: 0.0,
            ceil_dbfs: 0.0,
            clipped: false,
        };
        HopRing { head: AtomicU32::new(0), tail: AtomicU32::new(0), dropped: AtomicU32::new(0), buf: UnsafeCell::new([Z; N]) }
    }

    /// Producer: false (and counted) when full.
    pub fn push(&self, h: &Hop) -> bool {
        let head = self.head.load(Ordering::Relaxed);
        let tail = self.tail.load(Ordering::Acquire);
        if head.wrapping_sub(tail) as usize >= N {
            self.dropped.store(self.dropped.load(Ordering::Relaxed).wrapping_add(1), Ordering::Relaxed);
            return false;
        }
        // SAFETY: slot head%N is not visible to the consumer until head is published.
        unsafe { (*self.buf.get())[head as usize % N] = *h };
        self.head.store(head.wrapping_add(1), Ordering::Release);
        true
    }

    /// Consumer.
    pub fn pop(&self) -> Option<Hop> {
        let tail = self.tail.load(Ordering::Relaxed);
        let head = self.head.load(Ordering::Acquire);
        if head == tail {
            return None;
        }
        // SAFETY: the producer doesn't touch slot tail%N until tail is published.
        let h = unsafe { (*self.buf.get())[tail as usize % N] };
        self.tail.store(tail.wrapping_add(1), Ordering::Release);
        Some(h)
    }

    pub fn dropped(&self) -> u32 {
        self.dropped.load(Ordering::Relaxed)
    }
}

impl<const N: usize> Default for HopRing<N> {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fifo_and_full() {
        let r: HopRing<4> = HopRing::new();
        for i in 0..6 {
            let h = Hop { seq: i, ..Hop::default() };
            assert_eq!(r.push(&h), i < 4);
        }
        assert_eq!(r.dropped(), 2);
        for i in 0..4 {
            assert_eq!(r.pop().unwrap().seq, i);
        }
        assert!(r.pop().is_none());
    }
}
