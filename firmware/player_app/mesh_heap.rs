//! One value on the heap, outside MESH ON's block.
//!
//! MESH ON's block (the mesh and its tick stack, one allocation) is what a re-form after
//! MESH OFF must find in one piece in a fragmented heap, so it holds only what the mesh needs
//! all the time (mesh_ffi.rs `BLOCK_MAX`). State that exists only while something runs (a
//! member update's proxy, a relay's session) is a [`HeapBox`]: a small allocation of its own,
//! made when that thing starts and freed when it ends. The block keeps a pointer.
//!
//! `no_std`: the ESP-IDF heap (internal RAM), as ranging's table and the BLE leg.

use core::ops::{Deref, DerefMut};
use core::ptr::NonNull;

use crate::{heap_caps_aligned_alloc, heap_caps_free, CAPS_INTERNAL};

pub struct HeapBox<T>(NonNull<T>);

impl<T> HeapBox<T> {
    /// `v` on the heap; None if the heap has no room (`v` is dropped).
    pub fn new(v: T) -> Option<HeapBox<T>> {
        let p = NonNull::new(Self::alloc())?;
        // SAFETY: a fresh allocation of T's size and alignment.
        unsafe { p.as_ptr().write(v) };
        Some(HeapBox(p))
    }

    /// A T built in place by `init` (no T-sized temporary on the stack); None if the heap has
    /// no room (`init` is not called).
    ///
    /// # Safety
    /// `init` must leave a valid T at the (uninitialised, writable) pointer it is given.
    pub unsafe fn new_in_place(init: unsafe fn(*mut T)) -> Option<HeapBox<T>> {
        let p = NonNull::new(Self::alloc())?;
        init(p.as_ptr());
        Some(HeapBox(p))
    }

    /// The value back, its allocation freed.
    pub fn into_inner(self) -> T {
        let p = self.0.as_ptr();
        core::mem::forget(self);
        // SAFETY: p holds a T (written by new), read once, then freed without dropping it.
        unsafe {
            let v = p.read();
            heap_caps_free(p as *mut u8);
            v
        }
    }

    fn alloc() -> *mut T {
        // SAFETY: a plain allocation; null if none.
        unsafe { heap_caps_aligned_alloc(core::mem::align_of::<T>(), core::mem::size_of::<T>().max(1), CAPS_INTERNAL) as *mut T }
    }
}

impl<const N: usize> HeapBox<[u8; N]> {
    /// N zero bytes on the heap (built in place: no N-byte temporary on the stack).
    pub fn zeroed() -> Option<HeapBox<[u8; N]>> {
        let p = NonNull::new(Self::alloc())?;
        // SAFETY: a fresh allocation of N bytes; zero is a valid [u8; N].
        unsafe { p.as_ptr().write_bytes(0, 1) };
        Some(HeapBox(p))
    }
}

impl<T> Deref for HeapBox<T> {
    type Target = T;
    fn deref(&self) -> &T {
        // SAFETY: valid from new until drop.
        unsafe { self.0.as_ref() }
    }
}

impl<T> DerefMut for HeapBox<T> {
    fn deref_mut(&mut self) -> &mut T {
        // SAFETY: as deref; &mut self is unique.
        unsafe { self.0.as_mut() }
    }
}

impl<T> Drop for HeapBox<T> {
    fn drop(&mut self) {
        // SAFETY: the T new wrote, dropped once, then its allocation freed.
        unsafe {
            core::ptr::drop_in_place(self.0.as_ptr());
            heap_caps_free(self.0.as_ptr() as *mut u8);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::HeapBox;
    use crate::tests::heap;

    #[test]
    fn a_box_frees_its_allocation_once_and_refuses_when_the_heap_is_full() {
        let before = heap::frees();
        let b = HeapBox::new([7u32; 8]).unwrap();
        assert_eq!(b[3], 7);
        drop(b);
        assert_eq!(heap::frees(), before + 1, "freed on drop");
        let v = HeapBox::new(5u64).unwrap().into_inner();
        assert_eq!((v, heap::frees()), (5, before + 2), "into_inner frees it too");
        heap::fail_next(1);
        assert!(HeapBox::new(1u8).is_none(), "no memory: None");
        assert!(HeapBox::<[u8; 16]>::zeroed().is_some(), "the next one works");
        heap::fail_next(1);
        assert!(HeapBox::<[u8; 16]>::zeroed().is_none());
    }
}
