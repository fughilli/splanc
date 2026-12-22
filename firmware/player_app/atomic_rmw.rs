//! Atomic read-modify-write that also builds for the ESP32-C3 (rv32imc).
//!
//! The C3 has no 'A' extension, so core's atomics there have load/store only.
//! It is single-core, so masking machine interrupts around a load + store makes
//! the pair atomic against every other task and ISR. Elsewhere these are the
//! native operations.

use core::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, Ordering};

#[cfg(not(target_has_atomic = "8"))]
#[inline(always)]
fn with_irqs_off<R>(f: impl FnOnce() -> R) -> R {
    let saved: usize;
    // SAFETY: clears MIE and restores the previous value; nothing else changes.
    unsafe { core::arch::asm!("csrrci {0}, mstatus, 0x8", out(reg) saved) };
    let r = f();
    if saved & 0x8 != 0 {
        // SAFETY: re-enables MIE only if it was enabled on entry.
        unsafe { core::arch::asm!("csrsi mstatus, 0x8") };
    }
    r
}

#[inline]
pub fn swap_bool(a: &AtomicBool, v: bool, o: Ordering) -> bool {
    #[cfg(target_has_atomic = "8")]
    return a.swap(v, o);
    #[cfg(not(target_has_atomic = "8"))]
    with_irqs_off(|| {
        let old = a.load(Ordering::Acquire);
        a.store(v, Ordering::Release);
        let _ = o;
        old
    })
}

#[inline]
pub fn swap_u8(a: &AtomicU8, v: u8, o: Ordering) -> u8 {
    #[cfg(target_has_atomic = "8")]
    return a.swap(v, o);
    #[cfg(not(target_has_atomic = "8"))]
    with_irqs_off(|| {
        let old = a.load(Ordering::Acquire);
        a.store(v, Ordering::Release);
        let _ = o;
        old
    })
}

#[inline]
pub fn fetch_add_u32(a: &AtomicU32, v: u32, o: Ordering) -> u32 {
    #[cfg(target_has_atomic = "32")]
    return a.fetch_add(v, o);
    #[cfg(not(target_has_atomic = "32"))]
    with_irqs_off(|| {
        let old = a.load(Ordering::Acquire);
        a.store(old.wrapping_add(v), Ordering::Release);
        let _ = o;
        old
    })
}

#[inline]
pub fn compare_exchange_u8(a: &AtomicU8, cur: u8, new: u8, s: Ordering, f: Ordering) -> Result<u8, u8> {
    #[cfg(target_has_atomic = "8")]
    return a.compare_exchange(cur, new, s, f);
    #[cfg(not(target_has_atomic = "8"))]
    with_irqs_off(|| {
        let _ = (s, f);
        let old = a.load(Ordering::Acquire);
        if old == cur {
            a.store(new, Ordering::Release);
            Ok(old)
        } else {
            Err(old)
        }
    })
}
