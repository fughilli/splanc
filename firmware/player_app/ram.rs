//! Small heap allocations for state that exists only while a feature is in use.
//!
//! Static RAM is paid at every boot, before the LED buffers and MESH ON's block: on a C6 at
//! 580+580 LEDs the mesh's block did not fit after #1543, #1571 and #1200 added ~2 KB of
//! statics (topics' mailbox, scenes, the BLE mesh link). State that only a lamp using that
//! feature needs lives here instead, allocated when the feature starts (a loaded effect that
//! reads mesh topics, a stored or cued scene), never on the frame path, and freed when it
//! ends. A refusal is the feature's own clean answer (the caller says so); nothing waits.
//!
//! Internal RAM (ESP-IDF heap_caps) on the device; libc's malloc in host tests, with
//! [`lm_ram_test_refuse`] to make the next allocations fail.

#[cfg(target_arch = "riscv32")]
extern "C" {
    fn heap_caps_aligned_alloc(align: usize, size: usize, caps: u32) -> *mut u8;
    fn heap_caps_free(p: *mut u8);
}
/// MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL.
#[cfg(target_arch = "riscv32")]
const CAPS_INTERNAL: u32 = (1 << 2) | (1 << 11);

#[cfg(not(target_arch = "riscv32"))]
extern "C" {
    fn malloc(size: usize) -> *mut u8;
    fn free(p: *mut u8);
}

/// Host tests: refuse this many of the next allocations.
#[cfg(not(target_arch = "riscv32"))]
static mut REFUSE: u32 = 0;

/// Host tests: make the next `n` allocations here fail (0: none).
///
/// # Safety
/// Single test thread.
#[cfg(not(target_arch = "riscv32"))]
#[no_mangle]
pub unsafe extern "C" fn lm_ram_test_refuse(n: u32) {
    REFUSE = n;
}

/// Uninitialised room for one `T` (null: no room). The caller writes a whole `T` before use.
///
/// # Safety
/// The caller initialises the memory and frees it with [`free_of`].
pub(crate) unsafe fn alloc_of<T>() -> *mut T {
    let size = core::mem::size_of::<T>().max(1);
    #[cfg(target_arch = "riscv32")]
    {
        heap_caps_aligned_alloc(core::mem::align_of::<T>(), size, CAPS_INTERNAL) as *mut T
    }
    #[cfg(not(target_arch = "riscv32"))]
    {
        if REFUSE > 0 {
            REFUSE -= 1;
            return core::ptr::null_mut();
        }
        // malloc's alignment (16 on the hosts we test on) covers every T here.
        debug_assert!(core::mem::align_of::<T>() <= 16);
        malloc(size) as *mut T
    }
}

/// Free what [`alloc_of`] returned (null: nothing). `T` needs no drop.
///
/// # Safety
/// `p` from [`alloc_of`], not used after.
pub(crate) unsafe fn free_of<T>(p: *mut T) {
    if p.is_null() {
        return;
    }
    #[cfg(target_arch = "riscv32")]
    heap_caps_free(p as *mut u8);
    #[cfg(not(target_arch = "riscv32"))]
    free(p as *mut u8);
}
