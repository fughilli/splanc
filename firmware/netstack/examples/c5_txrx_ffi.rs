//! ESP32-C5 port, milestone M2 (docs/design/netstack-c5-port.md): transmit from our own
//! TX ring through the C5's re-laid-out per-queue TX block, with ACKs both ways, plus the
//! RX hand-over study.
//!
//! Built with `--cfg esp32c5`, so `regs::mac` is the C5 map: the per-queue TX PHY block
//! at 0x600A_54B0.. with stride 0x78 (C6: 0x600A_5488.., 0x74), and `mac_txrx_init`'s
//! TX config words one register higher. `TxRing::set_rate_ex` / `arm_ex`, `txq_result`
//! and `txq_completed` are the C6 player's code, unchanged otherwise.
//!
//! Two RX rings (A, 16 slots; B, 4 slots) let the C shim (`c5_txrx_probe.c`) hand the
//! RX DMA back and forth between rings that are both ours, so the hand-over can be
//! studied with the vendor fully detached.

#![no_std]
#![allow(static_mut_refs)]

use ledmapper_netstack::lmac;
use ledmapper_netstack::mac::RxRing;
use ledmapper_netstack::regs::mac as macregs;
use ledmapper_netstack::regs::mmio;
use ledmapper_netstack::tx::{self, TxRing};

static mut RING_A: RxRing<16> = RxRing::new();
static mut RING_B: RxRing<4> = RxRing::new();
static mut TX: TxRing<4> = TxRing::new();

/// The hardware queue M2 transmits on (management, as the C6 player).
const Q: usize = 0;

/// Run `f` on ring `which` (0 = A, else B).
macro_rules! with_ring {
    ($which:expr, $r:ident => $body:expr) => {
        if $which == 0 {
            let $r = &mut RING_A;
            $body
        } else {
            let $r = &mut RING_B;
            $body
        }
    };
}

/// The hand-over the C6 player runs (`lmac::datapath`): stop RX, point `RX_DSCR_BASE`
/// at ring `which`, request a descriptor reload, re-arm. Kept for the study (M2): on
/// the C5 it re-loads the previous ring; see `RxRing::install_verified`.
#[no_mangle]
pub extern "C" fn ns5_rx_install(which: u32) {
    unsafe {
        lmac::datapath::disable_rx();
        with_ring!(which, r => r.install());
        lmac::datapath::enable_rx();
    }
}

extern "C" {
    fn esp_rom_delay_us(us: u32);
}

/// The fixed hand-over (`RxRing::install_verified`): stop RX, point `RX_DSCR_BASE` at
/// ring `which`, re-arm, then reload until `RX_DSCR_NEXT` is in the ring: at most 400
/// reloads 300 us apart (120 ms). A busy channel drops reloads for much longer than one
/// frame: next to an AP at -20 dBm, 400 hand-overs needed up to 88 reloads (26 ms), and
/// 40 were not enough for 5 % of them. Returns the reload that
/// took, 0 if none did.
#[no_mangle]
pub extern "C" fn ns5_rx_handover(which: u32) -> u32 {
    let wait = || unsafe { esp_rom_delay_us(300) };
    unsafe { with_ring!(which, r => r.install_verified(400, wait)) }
}

/// Re-link ring `which` (every descriptor to the hardware, driver back at slot 0)
/// without touching a register; returns descriptor 0's address. For the C shim's own,
/// instrumented hand-over sequences.
#[no_mangle]
pub extern "C" fn ns5_ring_link(which: u32) -> u32 {
    unsafe {
        with_ring!(which, r => {
            r.link();
            r.desc_addr(0)
        })
    }
}

/// `[start, end)` of ring `which` in memory (descriptor pointers inside = ours).
///
/// # Safety
/// `out` points at 2 writable words.
#[no_mangle]
pub unsafe extern "C" fn ns5_ring_bounds(which: u32, out: *mut u32) {
    let (lo, n) = if which == 0 {
        (core::ptr::addr_of!(RING_A) as u32, core::mem::size_of::<RxRing<16>>())
    } else {
        (core::ptr::addr_of!(RING_B) as u32, core::mem::size_of::<RxRing<4>>())
    };
    *out = lo;
    *out.add(1) = lo + n as u32;
}

/// Reap ring `which` and copy the next frame, RX vector included, into `out`: the DMA
/// length plus up to 64 bytes past it (the C5's descriptor length stops short of the
/// MPDU its vector reports, M1), at most `cap`. Returns the DMA length (0 = none ready).
///
/// # Safety
/// `out` points at `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn ns5_rx_take(which: u32, out: *mut u8, cap: u32) -> u32 {
    with_ring!(which, r => {
        r.reap();
        let (idx, len) = match r.next_frame() {
            Some((idx, buf)) => (idx, buf.len()),
            None => return 0,
        };
        let raw = r.slot_buf(idx);
        let n = (len + 64).min(raw.len()).min(cap as usize);
        core::ptr::copy_nonoverlapping(raw.as_ptr(), out, n);
        r.recycle(idx);
        len as u32
    })
}

/// Queue a frame on hardware queue 0 and arm it: `TxRing::load_frame_next`, then
/// `set_rate_ex(rate, 0x14)` (rate 0 = the 1 Mb/s legacy template every C6 netstack
/// frame uses), then `arm_ex(ack)` (clears the queue's completed bit first). Returns the
/// slot, or -1 if the frame is too long.
///
/// # Safety
/// `frame` points at `len` readable bytes; the MAC and PHY are up.
#[no_mangle]
pub unsafe extern "C" fn ns5_tx_send(frame: *const u8, len: u32, rate: u32, ack: u32) -> i32 {
    let f = core::slice::from_raw_parts(frame, len as usize);
    let idx = match TX.load_frame_next(f, Q) {
        Ok(i) => i,
        Err(_) => return -1,
    };
    TX.set_rate_ex(idx, rate as u8, 0x14);
    TX.arm_ex(idx, ack != 0);
    TX.on_complete(idx); // the slot rotates (load_frame_next), as the C6 transport
    idx as i32
}

/// Queue 0 state: bit0 = completed (`txq_completed`), bit1 = armed but not yet taken
/// by the MAC (`arm_pending`).
#[no_mangle]
pub extern "C" fn ns5_tx_state() -> u32 {
    unsafe { (tx::txq_completed(Q) as u32) | ((TxRing::<4>::arm_pending(Q) as u32) << 1) }
}

/// Queue 0's completion word (PMD: status nibble bits 12-15, 0 = sent/ACKed,
/// 5 = ACK timeout).
#[no_mangle]
pub extern "C" fn ns5_tx_pmd() -> u32 {
    unsafe { tx::txq_result(Q) }
}

/// The C5 TX map this was built with, queue `q`: `[PLCP1, W2, W3, PWR, HTSIG, W6,
/// TXLEN, PLCP2, STATUS, PMD, FTM, TX_CONF0, TX_CONF1, TXQ_ENABLE]` addresses.
///
/// # Safety
/// `out` points at 14 writable words.
#[no_mangle]
pub unsafe extern "C" fn ns5_tx_map(q: u32, out: *mut u32) {
    let s = macregs::TXQ_STATUS_STRIDE;
    let q = q as usize;
    let v = [
        macregs::txq_reg(macregs::TXQ_PLCP1_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_W2_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_W3_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_PWR_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_HTSIG_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_W6_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_TXLEN_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_PLCP2_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_STATUS_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_PMD_BASE, q, s),
        macregs::txq_reg(macregs::TXQ_FTM_BASE, q, s),
        macregs::TX_CONF0,
        macregs::TX_CONF1,
        macregs::TXQ_ENABLE,
    ];
    for (i, a) in v.iter().enumerate() {
        *out.add(i) = *a as u32;
    }
}

/// Read a MAC register (the shim's dumps go through the same accessor as the stack).
#[no_mangle]
pub extern "C" fn ns5_rd(addr: u32) -> u32 {
    unsafe { mmio::read32(addr as usize) }
}

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}
