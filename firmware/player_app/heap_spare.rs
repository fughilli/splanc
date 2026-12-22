//! Optional heap blocks: taken only while something uses them, and only if what a connecting
//! app, Wi-Fi, Bluetooth and the mesh may still ask for stays free (mesh_disc_pause.h
//! `spare_for`, through main.cpp `lm_heap_spare`). The users are the beat (beat_ffi.rs) and
//! the raw-audio stream (audio_ffi.rs).

#[cfg(target_os = "none")]
mod imp {
    /// MALLOC_CAP_8BIT | MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL: never the C6's low-power RAM,
    /// which the heap falls back to for the largest messages.
    const CAPS: u32 = (1 << 2) | (1 << 3) | (1 << 11);
    extern "C" {
        fn lm_heap_spare(n: u32, app_open: bool) -> bool; // main.cpp
        fn heap_caps_aligned_alloc(align: usize, size: usize, caps: u32) -> *mut u8;
        fn heap_caps_free(p: *mut u8);
    }
    pub fn room_for<T>(app_open: bool) -> bool {
        // SAFETY: reads the heap's counters.
        unsafe { lm_heap_spare(core::mem::size_of::<T>() as u32, app_open) }
    }
    pub fn alloc<T>() -> *mut T {
        // SAFETY: an allocation.
        unsafe { heap_caps_aligned_alloc(core::mem::align_of::<T>(), core::mem::size_of::<T>(), CAPS) as *mut T }
    }
    pub unsafe fn free<T>(p: *mut T) {
        heap_caps_free(p as *mut u8)
    }
}

#[cfg(not(target_os = "none"))]
mod imp {
    use core::sync::atomic::{AtomicBool, Ordering};
    /// Host tests: whether the heap has room.
    pub static TEST_ROOM: AtomicBool = AtomicBool::new(true);
    extern "C" {
        fn posix_memalign(out: *mut *mut u8, align: usize, size: usize) -> i32;
        #[link_name = "free"]
        fn c_free(p: *mut u8);
    }
    pub fn room_for<T>(_app_open: bool) -> bool {
        TEST_ROOM.load(Ordering::Relaxed)
    }
    pub fn alloc<T>() -> *mut T {
        let mut p = core::ptr::null_mut();
        // SAFETY: an allocation; `p` is written on success.
        let rc = unsafe { posix_memalign(&mut p, core::mem::align_of::<T>().max(8), core::mem::size_of::<T>()) };
        if rc == 0 {
            p as *mut T
        } else {
            core::ptr::null_mut()
        }
    }
    pub unsafe fn free<T>(p: *mut T) {
        c_free(p as *mut u8)
    }
}

#[cfg(not(target_os = "none"))]
pub use imp::TEST_ROOM;
/// `alloc`: uninitialised, null when there is none. `free`: an `alloc`ed block.
pub(crate) use imp::{alloc, free, room_for};
