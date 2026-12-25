//! Rust side of the netstack ESP32-C5 port, milestone M3 (docs/design/netstack-c5-port.md):
//! a WPA2-PSK station on our own MAC rings. The C probe (`c5_sta_probe.c`) owns the
//! frame exchange; this file holds the rings (RX ring + verified hand-over, TX ring at an
//! explicit rate with an optional ACK), and the chip-independent STA state machine
//! (`sta::Sta`: open auth, association, the 4-way handshake, software CCMP), plus the
//! AES self-test that exercises the C5's hardware AES block (`ccmp::hw_aes`, C5 PCR words).
#![no_std]
#![allow(static_mut_refs)]

use ledmapper_bss::BssOption;
use ledmapper_netstack::mac::RxRing;
use ledmapper_netstack::regs::mmio;
use ledmapper_netstack::sta::{Out, Phase, Sta};
use ledmapper_netstack::tx::{self, TxRing};
use ledmapper_netstack::wpa::PmkDeriv;

static mut RX: RxRing<16> = RxRing::new();
static mut TX: TxRing<4> = TxRing::new();
static mut STA: BssOption<Sta> = BssOption::NONE;
static mut PMK: BssOption<PmkDeriv> = BssOption::NONE;

const Q: usize = 0;

extern "C" {
    fn esp_rom_delay_us(us: u32);
}

// ---- rings ---------------------------------------------------------------------------

/// Move the MAC's RX DMA onto our ring (RxRing::install_verified, M2). Returns the
/// number of reload requests it took (at most 400, 300 us apart: M2), 0 if it never took.
#[no_mangle]
pub extern "C" fn ns5_rx_handover() -> u32 {
    let wait = || unsafe { esp_rom_delay_us(300) };
    unsafe { RX.install_verified(400, wait) }
}

/// Take the next received frame: copies the slot (RX vector + MPDU) into `out`
/// and returns the descriptor length, 0 if none is ready.
#[no_mangle]
pub unsafe extern "C" fn ns5_rx_take(out: *mut u8, cap: u32) -> u32 {
    RX.reap();
    let (idx, len) = match RX.next_frame() {
        Some((idx, buf)) => (idx, buf.len()),
        None => return 0,
    };
    let raw = RX.slot_buf(idx);
    // The whole slot: the probe reads the MPDU length from the RX vector (the C5's
    // descriptor length stops short of it, M1), whose size differs by chip (64 / 92 B).
    let n = raw.len().min(cap as usize);
    core::ptr::copy_nonoverlapping(raw.as_ptr(), out, n);
    RX.recycle(idx);
    len as u32
}

/// Transmit `frame` once at rate code `rate` (p2p::tx_words), ACK expected if `ack`.
/// Returns the slot, or -1 if the ring refused it.
#[no_mangle]
pub unsafe extern "C" fn ns5_tx_send(frame: *const u8, len: u32, rate: u32, ack: u32) -> i32 {
    let f = core::slice::from_raw_parts(frame, len as usize);
    let idx = match TX.load_frame_next(f, Q) {
        Ok(i) => i,
        Err(_) => return -1,
    };
    TX.set_rate_ex(idx, rate as u8, PWR);
    TX.arm_ex(idx, ack != 0);
    TX.on_complete(idx);
    idx as i32
}

static mut PWR: u8 = 0x14;

/// The TX power byte for the next transmits (0x14 = the template's full power; the C6
/// steps are 1.25 dB). Returns the byte in force (capped by `tx::tx_pwr_cap`).
#[no_mangle]
pub extern "C" fn ns5_tx_set_pwr(pwr: u32) -> u32 {
    unsafe {
        PWR = (pwr as u8).min(tx::tx_pwr_cap());
        PWR as u32
    }
}

/// bit0 = the queue's completed bit, bit1 = a frame still armed.
#[no_mangle]
pub extern "C" fn ns5_tx_state() -> u32 {
    unsafe { (tx::txq_completed(Q) as u32) | ((TxRing::<4>::arm_pending(Q) as u32) << 1) }
}

/// The queue's PMD (result) word; status = bits 15:12 (0 ACKed, 5 ACK timeout).
#[no_mangle]
pub extern "C" fn ns5_tx_pmd() -> u32 {
    unsafe { tx::txq_result(Q) }
}

#[no_mangle]
pub extern "C" fn ns5_rd(addr: u32) -> u32 {
    unsafe { mmio::read32(addr as usize) }
}

// ---- station -------------------------------------------------------------------------

/// Start deriving the PMK for `ssid`/`pass` (PBKDF2, 4096 rounds) in steps.
#[no_mangle]
pub unsafe extern "C" fn ns5_pmk_begin(ssid: *const u8, ssid_len: u32, pass: *const u8, pass_len: u32) {
    let s = core::slice::from_raw_parts(ssid, ssid_len as usize);
    let p = core::slice::from_raw_parts(pass, pass_len as usize);
    PMK.set(PmkDeriv::new(p, s));
}

/// Advance the PMK derivation by up to `chunk` iterations; 1 once it is ready.
#[no_mangle]
pub extern "C" fn ns5_pmk_step(chunk: u32) -> u32 {
    unsafe {
        match PMK.as_mut() {
            Some(d) => d.step(chunk) as u32,
            None => 0,
        }
    }
}

/// Build the station from the derived PMK for `ap` (BSSID) as `own`, with `snonce`.
/// Returns 0 if the PMK is not ready.
#[no_mangle]
pub unsafe extern "C" fn ns5_sta_init(ap: *const u8, own: *const u8, snonce: *const u8) -> u32 {
    let Some(d) = PMK.as_mut() else { return 0 };
    let mut a = [0u8; 6];
    let mut o = [0u8; 6];
    let mut n = [0u8; 32];
    core::ptr::copy_nonoverlapping(ap, a.as_mut_ptr(), 6);
    core::ptr::copy_nonoverlapping(own, o.as_mut_ptr(), 6);
    core::ptr::copy_nonoverlapping(snonce, n.as_mut_ptr(), 32);
    STA.set(Sta::from_pmk(d.pmk(), a, o, n));
    1
}

/// Feed an EAPOL-Key frame (the 802.1X frame after LLC/SNAP). The reply (M2/M4) goes
/// to `out`. Returns (code << 16) | len: code 0 nothing, 1 send, 2 send and keys in.
#[no_mangle]
pub unsafe extern "C" fn ns5_sta_eapol(e: *const u8, len: u32, out: *mut u8, cap: u32) -> u32 {
    let Some(sta) = STA.as_mut() else { return 0 };
    let f = core::slice::from_raw_parts(e, len as usize);
    let code: u32 = match sta.on_eapol(f) {
        Out::Send(_) => 1,
        Out::Connected => 2,
        Out::None => return 0,
    };
    let r = sta.last_tx();
    let n = r.len().min(cap as usize);
    core::ptr::copy_nonoverlapping(r.as_ptr(), out, n);
    (code << 16) | n as u32
}

/// 1 once the 4-way handshake installed the keys.
#[no_mangle]
pub extern "C" fn ns5_sta_connected() -> u32 {
    unsafe { STA.as_ref().map_or(0, |s| (s.phase() == Phase::Connected) as u32) }
}

/// Length of the installed group key (16 for CCMP), 0 if none.
#[no_mangle]
pub extern "C" fn ns5_sta_gtk_len() -> u32 {
    unsafe { STA.as_ref().map_or(0, |s| s.gtk_len() as u32) }
}

/// CCMP-protect a data MPDU: `hdr` (24 or 26 bytes, Protected set) + `payload`.
#[no_mangle]
pub unsafe extern "C" fn ns5_sta_encrypt(hdr: *const u8, hl: u32, p: *const u8, pl: u32, out: *mut u8, cap: u32) -> u32 {
    let Some(sta) = STA.as_mut() else { return 0 };
    let h = core::slice::from_raw_parts(hdr, hl as usize);
    let p = core::slice::from_raw_parts(p, pl as usize);
    let o = core::slice::from_raw_parts_mut(out, cap as usize);
    sta.encrypt_data(h, p, o) as u32
}

/// CCMP-verify and decrypt a protected data MPDU (PTK, or GTK if group-addressed).
/// Writes the plaintext (LLC/SNAP + L3) to `out`; 0 on failure.
#[no_mangle]
pub unsafe extern "C" fn ns5_sta_decrypt(f: *const u8, fl: u32, out: *mut u8, cap: u32) -> u32 {
    let Some(sta) = STA.as_ref() else { return 0 };
    let f = core::slice::from_raw_parts(f, fl as usize);
    let o = core::slice::from_raw_parts_mut(out, cap as usize);
    sta.decrypt_data(f, o).unwrap_or(0) as u32
}

// ---- AES ------------------------------------------------------------------------------

/// FIPS-197 AES-128 vector through `ccmp::Aes128` (the hardware block on a C5 build).
/// Returns bit0 encrypt OK, bit1 decrypt OK, bit2 = the hardware path is compiled in.
#[no_mangle]
pub extern "C" fn ns5_aes_selftest() -> u32 {
    use ledmapper_netstack::ccmp::Aes128;
    let key: [u8; 16] = core::array::from_fn(|i| i as u8);
    let pt: [u8; 16] = core::array::from_fn(|i| (i as u8) * 0x11);
    let ct: [u8; 16] = [
        0x69, 0xc4, 0xe0, 0xd8, 0x6a, 0x7b, 0x04, 0x30, 0xd8, 0xcd, 0xb7, 0x80, 0x70, 0xb4, 0xc5, 0x5a,
    ];
    let aes = Aes128::new(&key);
    let mut b = pt;
    aes.encrypt_block(&mut b);
    let enc = b == ct;
    aes.decrypt_block(&mut b);
    let dec = b == pt;
    let hw = cfg!(all(target_arch = "riscv32", target_feature = "a"));
    (enc as u32) | ((dec as u32) << 1) | ((hw as u32) << 2)
}

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}
