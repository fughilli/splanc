//! ESP32-C5 port, milestone M1 (docs/design/netstack-c5-port.md): the heapless MAC RX
//! ring on C5 silicon, 2.4 GHz.
//!
//! The same `RxRing` + `lmac::datapath` code the C6 player runs, unchanged: the C5's
//! WiFi-MAC RX registers (`RX_CTRL` 0x600A_4080, `RX_DSCR_BASE/NEXT/LAST`
//! 0x600A_4084..408C, `INT_STATUS/CLEAR` 0x600A_4C48/4C4C) are at the C6 addresses in
//! the C5 `libpp` (see the design doc's register table). What M1 measures instead of
//! assuming is the RX vector header in front of each frame: 92 bytes on the C6 (MAC
//! version 2), predicted 64 on the C5 (MAC version 3, `sizeof(esp_wifi_rxctrl_t)`).
//!
//! The C shim (`c5_rx_sniff.c`) brings the PHY up through the vendor driver, takes
//! a vendor promiscuous reference, then hands the ring to [`ns5_rx_install`] and
//! drains it with [`ns5_rx_take`].

#![no_std]
#![allow(static_mut_refs)]

use ledmapper_netstack::lmac;
use ledmapper_netstack::mac::RxRing;
use ledmapper_netstack::regs::mac as macregs;
use ledmapper_netstack::regs::mmio;

/// In-flight frames (static RAM, stable address: the descriptors point into it).
const SLOTS: usize = 16;
static mut RING: RxRing<SLOTS> = RxRing::new();

/// Frames found ready at a poll, high-water (how close the ring came to full).
static mut HWM: u32 = 0;

/// Stop the MAC RX DMA, point `RX_DSCR_BASE` at our ring, re-arm (reload + bits 31|27).
#[no_mangle]
pub extern "C" fn ns5_rx_install() {
    unsafe {
        lmac::datapath::disable_rx();
        RING.install();
        lmac::datapath::enable_rx();
    }
}

/// Reap the ring and copy the next completed slot, RX vector header included, into
/// `out`: the DMA length plus up to 64 bytes past it (the C5's descriptor length stops
/// short of the MPDU + FCS its RX vector reports), at most `cap`. Returns the DMA length
/// from the descriptor (0 = nothing ready). The caller locates the 802.11 header and
/// the real length itself: those are what M1 measures.
///
/// # Safety
/// `out` points at `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn ns5_rx_take(out: *mut u8, cap: u32) -> u32 {
    if RING.reap() > 0 {
        let ready = RING.ready_count() as u32;
        if ready > HWM {
            HWM = ready;
        }
    }
    let (idx, len) = match RING.next_frame() {
        Some((idx, buf)) => (idx, buf.len()),
        None => return 0,
    };
    let raw = RING.slot_buf(idx);
    let n = (len + 64).min(raw.len()).min(cap as usize);
    core::ptr::copy_nonoverlapping(raw.as_ptr(), out, n);
    RING.recycle(idx);
    len as u32
}

/// Link the ring (descriptors chained, every one handed to hardware) without touching
/// any MAC register, and return descriptor 0's address. For the C shim's own hand-over
/// sequences (M1 compares them on silicon).
#[no_mangle]
pub extern "C" fn ns5_rx_link() -> u32 {
    unsafe {
        RING.link();
        RING.desc_addr(0)
    }
}

/// Address of descriptor `i` of our ring.
#[no_mangle]
pub extern "C" fn ns5_rx_desc_addr(i: u32) -> u32 {
    unsafe { RING.desc_addr(i as usize) }
}

/// Diagnostics: `[RX_CTRL, RX_DSCR_BASE, RX_DSCR_NEXT, RX_DSCR_LAST, desc0.word0,
/// ring start, ring end, ready high-water]`. `RX_DSCR_BASE` and `RX_DSCR_NEXT` inside
/// `[ring start, ring end)` mean the MAC is walking OUR ring, not the vendor's.
///
/// # Safety
/// `out` points at 8 writable words.
#[no_mangle]
pub unsafe extern "C" fn ns5_rx_diag(out: *mut u32) {
    let lo = core::ptr::addr_of!(RING) as u32;
    let hi = lo + core::mem::size_of::<RxRing<SLOTS>>() as u32;
    let v = [
        mmio::read32(0x600A_4080),
        mmio::read32(macregs::RX_DSCR_BASE),
        mmio::read32(macregs::RX_DSCR_NEXT),
        mmio::read32(macregs::RX_DSCR_LAST),
        RING.peek_word0(0),
        lo,
        hi,
        HWM,
    ];
    core::ptr::copy_nonoverlapping(v.as_ptr(), out, 8);
}

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}
