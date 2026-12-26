//! Heapless lower-MAC TX — a fixed pool of transmit buffers over the per-queue
//! TXQ registers (see `regs::mac::TXQ_*`).
//!
//! The pool is `N` static [`MAX_FRAME`] slots: an enqueue on a full pool is
//! refused (bounded back-pressure) and every transmit reuses a fixed buffer —
//! no allocation, no growth.
//!
//! As on RX, the ring *logic* (slot ownership, back-pressure, completion) is
//! host-testable; the MMIO that arms a hardware queue is a thin, isolated layer.
//!
//! ## TX submission mechanism (measured on silicon, M1a `wifi_tx_probe`)
//!
//! Unlike RX, there is NO per-queue buffer-pointer register. Each TX frame is
//! submitted through a 3-word **lldesc descriptor** (same format as the RX ring:
//! `word0 = size[13:0] | length[27:14] | flags[31:28]`, `word1` = frame buffer,
//! `word2` = next/0). The frame buffer holds the raw 802.11 frame from offset 0
//! (no TX vector header, unlike RX's 92-byte prefix). The descriptor's ADDRESS is
//! encoded into PLCP0:
//!
//! ```text
//! PLCP0(0x600A_4D6C - q*0x10) = (desc_addr - 0x4080_0000) | 0x0060_0000 | 0xC000_0000
//!                                \____ offset into HP-SRAM ____/  \marker/  \enable+valid/
//! ```
//!
//! Rate/format live in the 0x54xx-q*0x74 block: PLCP1 (`0x5488`), signal
//! (`0x54ac`), len (`0x54b8`). Arm = the 0xC000_0000 bits (bit31 enable + bit30
//! valid, from `hal_mac_txq_enable`); `hal_mac_set_txq_invalid` clears bit30.
//!
//! The frame buffer the descriptor points at is `[8-byte TX header][802.11
//! frame]` — an 8-byte hardware TX prefix precedes the MAC frame (byte 0 mirrors
//! the PLCP1 rate/format nibble; the 802.11 frame starts at offset 8).
//!
//! VALIDATED on silicon (M1b `wifi_tx_driver`): arming our own descriptor via
//! this mechanism transmitted a valid probe request over the air — real APs
//! answered with probe responses addressed to our unique source MAC. The
//! length-dependent PHY SIGNAL/rate encoding for ARBITRARY frames is the
//! remaining piece (M1b); the proof reused a captured rate-register set.

use core::sync::atomic::{AtomicU32, AtomicU8, Ordering};

use crate::regs::{mac, mmio};
use crate::rx::{Buf, Overflow, MAX_FRAME};

/// The template's TX power byte (the low byte of the `0x54ac` word): full power.
pub const TX_PWR_FULL: u8 = 0x14;
/// Measured on silicon (docs/design/mesh-m3a.md): the power byte is linear at about
/// 1.25 dB per step (RSSI -19/-29/-39 dBm at 0x14/0x0C/0x04), so 4 steps = 5 dB.
pub const TX_PWR_DB_PER_4_STEPS: u8 = 5;

/// The cap every transmit's power byte is clamped to ([`set_tx_atten_db`]). Per thread
/// under test, like the stub register file, so parallel tests don't see each other's cap.
#[cfg(not(test))]
static TX_PWR_CAP: AtomicU8 = AtomicU8::new(TX_PWR_FULL);
#[cfg(test)]
std::thread_local! {
    static TX_PWR_CAP: AtomicU8 = const { AtomicU8::new(TX_PWR_FULL) };
}
#[cfg(not(test))]
fn with_cap<R>(f: impl FnOnce(&AtomicU8) -> R) -> R {
    f(&TX_PWR_CAP)
}
#[cfg(test)]
fn with_cap<R>(f: impl FnOnce(&AtomicU8) -> R) -> R {
    TX_PWR_CAP.with(f)
}

/// The power byte for `atten_db` dB below full power, rounded to the nearest step
/// (1.25 dB) and floored at 0 (about 25 dB down).
pub const fn pwr_for_atten_db(atten_db: u8) -> u8 {
    let steps = (atten_db as u32 * 4 + TX_PWR_DB_PER_4_STEPS as u32 / 2) / TX_PWR_DB_PER_4_STEPS as u32;
    if steps >= TX_PWR_FULL as u32 { 0 } else { TX_PWR_FULL - steps as u8 }
}

/// Cap every transmit (both submit paths) at `atten_db` dB below full power; 0 restores
/// full power. Returns the power byte now in force.
pub fn set_tx_atten_db(atten_db: u8) -> u8 {
    let p = pwr_for_atten_db(atten_db);
    with_cap(|c| c.store(p, Ordering::Relaxed));
    p
}

/// The power byte cap now in force (`TX_PWR_FULL` unless lowered).
pub fn tx_pwr_cap() -> u8 {
    with_cap(|c| c.load(Ordering::Relaxed))
}

/// The C6 lower-MAC exposes several EDCA transmit queues; management/assoc
/// traffic and the four access categories map onto these. The per-queue
/// register math is `base - queue*stride`.
pub const HW_TXQ_COUNT: usize = 5;

/// One TX slot: a fixed frame buffer, the valid length, which hardware queue it
/// was handed to, and whether the hardware still owns it (mirrors the TXQ enable
/// bit the completion path clears).
struct TxSlot {
    buf: [u8; MAX_FRAME],
    len: usize,           // total buffer length (TX header + 802.11 frame)
    frame_len_802: usize, // 802.11 frame length (the PHY SIGNAL length)
    queue: usize,
    owned_by_hw: bool,
    secure: bool,         // request hardware CCMP encrypt (descriptor word0 bit 29)
}

impl TxSlot {
    const fn new() -> Self {
        TxSlot {
            buf: [0u8; MAX_FRAME],
            len: 0,
            frame_len_802: 0,
            queue: 0,
            owned_by_hw: false,
            secure: false,
        }
    }
}

/// Bytes of hardware TX header prepended before the 802.11 frame (M1b-measured on
/// silicon): byte0 holds the 802.11 frame length (the PHY SIGNAL length); the
/// frame proper starts at offset 8.
pub const TX_HDR_LEN: usize = 8;

/// A TX lldesc descriptor (same 3-word format as the RX ring): `word0` packs
/// `size[13:0] | length[27:14] | flags[31:28]` (bit31 OWN, bit30 EOF), `word1` is
/// the frame buffer pointer, `word2` the next descriptor (0 = single-frame).
#[repr(C)]
struct TxDesc {
    word0: u32,
    buf: u32,
    next: u32,
}

impl TxDesc {
    const fn zero() -> Self {
        TxDesc { word0: 0, buf: 0, next: 0 }
    }
}

const TX_OWN: u32 = 1 << 31; // hand-off to hardware
const TX_EOF: u32 = 1 << 30; // end-of-frame (single-descriptor frame)
// NOTE: descriptor word0 bit29 is the FTM (Fine Timing Measurement) timestamp bit
// (lmacTxFrame gates wDev_ftm_set_t1t4 on it), NOT a crypto flag — setting it made the
// hardware attempt FTM on a data frame and silently drop it pre-TX. Hardware CCMP encrypt
// is driven by the 802.11 Protected FrameControl bit + an address-matched key slot, with
// no manual descriptor crypto bit. So TX_SEC contributes no word0 flag; `secure` only
// tells the length/PLCP math to reserve the 8-byte MIC the engine appends.
const TX_SEC: u32 = 0;
const TX_LEN_SHIFT: u32 = 14; // length[27:14]
const TX_SIZE_MASK: u32 = 0x3fff; // size[13:0]

/// HP-SRAM base the TX-descriptor offset in PLCP0 is relative to (M1a-measured).
const SRAM_BASE: u32 = 0x4080_0000;
/// PLCP0 fixed marker bits set alongside the descriptor offset.
const PLCP0_MARKER: u32 = 0x0060_0000;
/// PLCP0 arm bits: bit31 enable + bit30 valid (`hal_mac_txq_enable |= 0xC000_0000`).
const PLCP0_ARM: u32 = 0xC000_0000;
/// PLCP0 bit30: the armed descriptor has not been taken by the MAC yet.
const PLCP0_VALID: u32 = 0x4000_0000;

/// Encode a TX descriptor's CPU address into the PLCP0 register value that arms
/// its queue (M1a): `(desc_addr - 0x4080_0000) | marker | arm-bits`. Split out so
/// the bit-twiddling is host-testable without MMIO.
pub fn plcp0_for_desc(desc_addr: u32) -> u32 {
    ((desc_addr.wrapping_sub(SRAM_BASE)) & 0x7_ffff) | PLCP0_MARKER | PLCP0_ARM
}

/// Fixed-capacity TX ring. `N` in-flight frames; total static RAM =
/// `N * MAX_FRAME` + the descriptor array, a compile-time constant.
pub struct TxRing<const N: usize> {
    slots: [TxSlot; N],
    descs: [TxDesc; N],
    // Next slot `load_frame_next` fills (round-robin).
    cursor: usize,
}

impl<const N: usize> TxRing<N> {
    pub const fn new() -> Self {
        TxRing {
            slots: [const { TxSlot::new() }; N],
            descs: [const { TxDesc::zero() }; N],
            cursor: 0,
        }
    }

    // --- host-testable ring logic (no MMIO) ---------------------------------

    /// Copy `frame` into a free slot bound to hardware queue `ac` (an access
    /// category, `0..HW_TXQ_COUNT`). Returns the slot index, or
    /// `Err(Overflow)` if the pool is full — a TX flood is refused, never
    /// allocated. Frames longer than [`MAX_FRAME`] are also refused.
    pub fn enqueue(&mut self, frame: &[u8], ac: usize) -> Result<usize, Overflow> {
        if frame.len() > MAX_FRAME || ac >= HW_TXQ_COUNT {
            return Err(Overflow);
        }
        for i in 0..N {
            if !self.slots[i].owned_by_hw {
                self.slots[i].buf[..frame.len()].copy_from_slice(frame);
                self.slots[i].len = frame.len();
                self.slots[i].frame_len_802 = frame.len();
                self.slots[i].queue = ac;
                self.slots[i].owned_by_hw = true;
                return Ok(i);
            }
        }
        Err(Overflow) // pool full -> back-pressure
    }

    /// Load an 802.11 `frame` for transmit on access category `ac`, building the
    /// slot buffer as `[8-byte TX header | frame]` with the 802.11 length in the
    /// header (byte 0, and its high nibble in byte 1) — the layout the hardware
    /// expects (M1b). Records the 802.11 length for [`set_rate`]. Returns the slot
    /// index, or `Err(Overflow)` if the pool is full or the frame is too long.
    ///
    /// This is the real transmit entry point (vs. [`enqueue`], which stores a raw
    /// buffer for the ring-logic tests). Call [`set_rate`] then [`arm`] next.
    pub fn load_frame(&mut self, frame: &[u8], ac: usize) -> Result<usize, Overflow> {
        if frame.len() + TX_HDR_LEN > MAX_FRAME || ac >= HW_TXQ_COUNT {
            return Err(Overflow);
        }
        for i in 0..N {
            if !self.slots[i].owned_by_hw {
                self.fill(i, frame, ac);
                return Ok(i);
            }
        }
        Err(Overflow)
    }

    /// Build slot `i` as `[8-byte TX header | frame]` (length checked by the caller).
    fn fill(&mut self, i: usize, frame: &[u8], ac: usize) {
        let s = &mut self.slots[i];
        s.buf[..TX_HDR_LEN].fill(0);
        s.buf[0] = (frame.len() & 0xff) as u8;
        s.buf[1] = ((frame.len() >> 8) & 0x0f) as u8;
        s.buf[TX_HDR_LEN..TX_HDR_LEN + frame.len()].copy_from_slice(frame);
        s.len = TX_HDR_LEN + frame.len();
        s.frame_len_802 = frame.len();
        s.queue = ac;
        s.secure = false;
        s.owned_by_hw = true;
    }

    /// Load `frame` into the NEXT slot round-robin, never the slot armed last.
    ///
    /// The MAC has no completion we track on the direct-submission path (the descriptor's
    /// OWN bit is never cleared) and may still be reading a frame's buffer while it is on
    /// air. `load_frame` picks the first free slot, which (freed straight after `arm`) is
    /// always slot 0, so every frame was written into the buffer of the one before it.
    /// Rotating through the `N` slots leaves the previous `N - 1` buffers untouched.
    /// NOTE: this alone does not stop back-to-back loss — re-arming the queue while its
    /// previous frame is still on air loses that frame too; the transport paces arms by
    /// airtime (netstack_transport.cpp `tx_pace_before`), and the caller waits for the
    /// queue's previous arm to be taken ([`arm_pending`]).
    pub fn load_frame_next(&mut self, frame: &[u8], ac: usize) -> Result<usize, Overflow> {
        let i = self.cursor % N;
        if frame.len() + TX_HDR_LEN > MAX_FRAME || ac >= HW_TXQ_COUNT {
            return Err(Overflow);
        }
        self.cursor = (i + 1) % N;
        self.fill(i, frame, ac);
        Ok(i)
    }

    /// Whether hardware queue `queue` still holds an armed-but-not-yet-taken descriptor
    /// (PLCP0's valid bit, bit 30, set by `arm` and cleared by the MAC when it picks the
    /// descriptor up). Arming over it would replace that frame before it ever went out.
    ///
    /// # Safety
    /// MMIO; the MAC must be initialized.
    pub unsafe fn arm_pending(queue: usize) -> bool {
        let plcp = mac::txq_reg(mac::TXQ_PLCP0_BASE, queue, mac::TXQ_STRIDE);
        mmio::read32(plcp) & PLCP0_VALID != 0
    }

    /// Request hardware CCMP encryption for slot `idx` (sets the descriptor's secure
    /// flag, word0 bit 29). The frame must already carry the 8-byte CCMP-header space
    /// after the 802.11 header and 8-byte MIC space at the tail; the MAC fills the PN +
    /// MIC and encrypts the payload, keying off the destination address.
    pub fn mark_secure(&mut self, idx: usize) {
        if idx < N {
            self.slots[idx].secure = true;
            // The vendor's secure-TX builder (ppProcTxSecFrame) fills more of the 8-byte
            // hardware TX header than the plain length: byte2 = the 802.11 sequence-control
            // high nibble (dot11hdr[22] >> 4), and bytes4-5 = the fragmentation headroom
            // (fragThreshold - framelen) >> 2. The plaintext datapath leaves these zero;
            // the crypto pipeline appears to require them (it dequeues but drops our frame).
            let flen = self.slots[idx].frame_len_802 as u32;
            let buf = &mut self.slots[idx].buf;
            // 802.11 header starts at TX_HDR_LEN; seq-control low byte is dot11 offset 22.
            let seq_lo = buf[TX_HDR_LEN + 22];
            buf[2] = seq_lo >> 4;
            const FRAG_THRESH: u32 = 2346;
            let headroom = FRAG_THRESH.saturating_sub(flen) >> 2;
            buf[4] = (headroom & 0xff) as u8;
            buf[5] = ((headroom >> 8) & 0xff) as u8;
        }
    }

    /// Mark slot `idx` transmitted (hardware raised completion); the slot returns
    /// to the free pool. Idempotent and bounds-checked.
    pub fn on_complete(&mut self, idx: usize) {
        if idx < N {
            self.slots[idx].owned_by_hw = false;
            self.slots[idx].len = 0;
        }
    }

    /// Number of slots currently owned by hardware (in flight).
    pub fn in_flight(&self) -> usize {
        self.slots.iter().filter(|s| s.owned_by_hw).count()
    }

    /// Read back descriptor `idx`'s word0 after the hardware has processed it — a
    /// diagnostic for secure-TX debugging (OWN still set = never dequeued; OWN
    /// cleared with a flag bit in [31:28] = hardware error/secure-drop).
    pub fn desc_word0(&self, idx: usize) -> u32 {
        if idx < N {
            self.descs[idx].word0
        } else {
            0
        }
    }

    /// Copy the next queued frame into `out`, free its slot, and return its
    /// length (0 if the ring is empty or `out` is too small). The driver calls
    /// this to hand a built frame to the transmit path.
    pub fn pop_into(&mut self, out: &mut [u8]) -> usize {
        for i in 0..N {
            if self.slots[i].owned_by_hw {
                let len = self.slots[i].len;
                if len == 0 || len > out.len() {
                    self.on_complete(i);
                    return 0;
                }
                out[..len].copy_from_slice(&self.slots[i].buf[..len]);
                self.on_complete(i);
                return len;
            }
        }
        0
    }

    // --- MMIO glue (per-queue TXQ registers) --------------------------------

    /// Global TX bring-up: set the TX rate/duration config words and assert the
    /// global TXQ enable.
    ///
    /// # Safety
    /// MMIO; the MAC must be initialized and clocked.
    pub unsafe fn init_tx() {
        // TX config words: keep the low 16 bits, set the rate/duration field.
        mmio::write32(mac::TX_CONF0, mmio::read32(mac::TX_CONF0) & 0xffff | 0x0500_0000);
        mmio::write32(mac::TX_CONF1, mmio::read32(mac::TX_CONF1) & 0xffff | 0x0500_0000);
        // Assert the global TXQ enable bits.
        mmio::write32(mac::TXQ_ENABLE, mmio::read32(mac::TXQ_ENABLE) | 0x11);
    }

    /// Arm hardware queue `queue` to transmit slot `idx` using the measured C6
    /// submission mechanism (M1a `wifi_tx_probe`): build the slot's TX lldesc
    /// descriptor (OWN+EOF, length = frame length, buf = frame), then write PLCP0
    /// with the descriptor's address encoded in + the arm bits. The frame buffer
    /// holds the raw 802.11 frame from offset 0 (no TX vector header).
    ///
    /// The caller MUST have programmed the per-queue rate/format registers via
    /// [`set_rate`] for `queue` BEFORE calling `arm`, since the PLCP0 write with
    /// `0xC000_0000` arms the DMA immediately.
    ///
    /// # Safety
    /// MMIO; `self` must be `'static` (the descriptor stores a raw
    /// pointer into `self` and the hardware DMAs the frame buffer), and the MAC +
    /// PHY must be initialized.
    pub unsafe fn arm(&mut self, idx: usize) {
        if idx >= N {
            return;
        }
        let queue = self.slots[idx].queue;
        let len = (self.slots[idx].len as u32) & TX_SIZE_MASK;
        // Build the TX descriptor: hand it to hardware (OWN), mark it the last
        // descriptor of the frame (EOF), set size+length to the frame length, and
        // point it at the frame buffer.
        self.descs[idx].buf = self.slots[idx].buf.as_ptr() as u32;
        self.descs[idx].next = 0;
        // For a secure frame the MAC appends the 8-byte CCMP MIC on the air, so the
        // descriptor's length (on-air) field = size (buffer) + 8; size is the buffer.
        let (sec, length) = if self.slots[idx].secure { (TX_SEC, len + 8) } else { (0, len) };
        self.descs[idx].word0 = TX_OWN | TX_EOF | sec | (length << TX_LEN_SHIFT) | len;
        // Encode the descriptor's address into PLCP0 and arm the queue.
        let desc_addr = core::ptr::addr_of!(self.descs[idx]) as u32;
        let plcp = mac::txq_reg(mac::TXQ_PLCP0_BASE, queue, mac::TXQ_STRIDE);
        mmio::write32(plcp, plcp0_for_desc(desc_addr));
    }

    /// Program slot `idx`'s per-queue rate/format registers for a legacy transmit,
    /// using the values measured + validated on silicon (M1b `wifi_tx_driver`
    /// transmitted a from-scratch probe request that real APs answered). The 802.11
    /// frame length goes into PLCP1's low 12 bits (`0x5488`, the PHY SIGNAL length);
    /// the remaining words are the length-independent legacy-OFDM rate template.
    /// Must be called before [`arm`] for the same queue.
    ///
    /// # Safety
    /// MMIO; the MAC + PHY must be initialized.
    pub unsafe fn set_rate(&self, idx: usize) {
        if idx >= N {
            return;
        }
        let queue = self.slots[idx].queue;
        // PLCP1 (the PHY SIGNAL length) is the 802.11 frame length PLUS the 4-byte
        // FCS the hardware appends. Measured on silicon (wifi_auth_replay): setting
        // just `frame_len` makes the SIGNAL 4 bytes short, so the receiver's FCS
        // check fails and the frame is silently dropped — APs still answer probe
        // requests (lenient discovery) but auth/assoc are dropped, which is exactly
        // why our earlier auth got no response. `+ 4` makes the AP answer our auth.
        // PLCP1 = 802.11 length + 4 (FCS); a secure frame also carries the 8-byte MIC
        // the MAC appends, so include it in the PHY SIGNAL length.
        let mic = if self.slots[idx].secure { 8 } else { 0 };
        let flen = (self.slots[idx].frame_len_802 as u32 + mic + 4) & 0xfff;
        // Sequence/duration control word in the 0x4d block (stride 0x10, alongside
        // PLCP0). Captured with an incrementing counter + 0x077; a fixed value
        // suffices for the first frame of an exchange.
        mmio::write32(mac::txq_reg(0x600A_4D68, queue, mac::TXQ_STRIDE), 0x1200_0077);
        let s = mac::TXQ_STATUS_STRIDE;
        mmio::write32(mac::txq_reg(mac::TXQ_PLCP1_BASE, queue, s), flen); // PLCP1 = 802.11 length
        mmio::write32(mac::txq_reg(mac::TXQ_W2_BASE, queue, s), 0x0002_0000);
        mmio::write32(mac::txq_reg(mac::TXQ_W3_BASE, queue, s), 0x0011_1110);
        // Signal word: the template's 0x1414_0014, its low byte the power (capped).
        mmio::write32(mac::txq_reg(mac::TXQ_PWR_BASE, queue, s), 0x1414_0000 | tx_pwr_cap() as u32);
        mmio::write32(mac::txq_reg(mac::TXQ_HTSIG_BASE, queue, s), 0x0000_4081);
        mmio::write32(mac::txq_reg(mac::TXQ_W6_BASE, queue, s), 0x0040_0000);
        mmio::write32(mac::txq_reg(mac::TXQ_TXLEN_BASE, queue, s), 0x0040_0000);
        mmio::write32(mac::txq_reg(mac::TXQ_PLCP2_BASE, queue, s), 0x0040_0004);
    }

    /// [`set_rate`] at an explicit TX rate code (`p2p::tx_words`) and TX power byte
    /// (`pwr`, the low byte of the queue's power word; 0x14 is the template's), for the
    /// P2P path (mesh M3a). Rate 0 with `pwr = 0x14` writes exactly what [`set_rate`] does.
    /// `pwr` is clamped to the cap ([`set_tx_atten_db`]).
    ///
    /// # Safety
    /// MMIO; the MAC + PHY must be initialized.
    pub unsafe fn set_rate_ex(&self, idx: usize, rate: u8, pwr: u8) {
        if idx >= N {
            return;
        }
        let queue = self.slots[idx].queue;
        let w = crate::p2p::tx_words(rate, self.slots[idx].frame_len_802);
        mmio::write32(mac::txq_reg(0x600A_4D68, queue, mac::TXQ_STRIDE), 0x1200_0077);
        let s = mac::TXQ_STATUS_STRIDE;
        mmio::write32(mac::txq_reg(mac::TXQ_PLCP1_BASE, queue, s), w.plcp1);
        mmio::write32(mac::txq_reg(mac::TXQ_W2_BASE, queue, s), 0x0002_0000);
        mmio::write32(mac::txq_reg(mac::TXQ_W3_BASE, queue, s), 0x0011_1110);
        let pwr = pwr.min(tx_pwr_cap());
        mmio::write32(mac::txq_reg(mac::TXQ_PWR_BASE, queue, s), 0x1414_0000 | pwr as u32);
        mmio::write32(mac::txq_reg(mac::TXQ_HTSIG_BASE, queue, s), 0x0000_4081);
        mmio::write32(mac::txq_reg(mac::TXQ_W6_BASE, queue, s), 0x0040_0000);
        mmio::write32(mac::txq_reg(mac::TXQ_TXLEN_BASE, queue, s), w.txlen);
        mmio::write32(mac::txq_reg(mac::TXQ_PLCP2_BASE, queue, s), w.resp_dur);
    }

    /// [`arm`], optionally expecting an ACK (PLCP0 ack-type 1, `p2p::PLCP0_ACK_NORMAL`):
    /// the MAC then waits for the peer's ACK and reports the outcome in the queue's PMD
    /// word ([`txq_result`]). Clears the queue's completed bit first, so
    /// [`txq_completed`] reports this frame.
    ///
    /// # Safety
    /// As [`arm`].
    pub unsafe fn arm_ex(&mut self, idx: usize, ack: bool) {
        if idx >= N {
            return;
        }
        let queue = self.slots[idx].queue;
        txq_clear(queue);
        let len = (self.slots[idx].len as u32) & TX_SIZE_MASK;
        self.descs[idx].buf = self.slots[idx].buf.as_ptr() as u32;
        self.descs[idx].next = 0;
        self.descs[idx].word0 = TX_OWN | TX_EOF | (len << TX_LEN_SHIFT) | len;
        let desc_addr = core::ptr::addr_of!(self.descs[idx]) as u32;
        let plcp = mac::txq_reg(mac::TXQ_PLCP0_BASE, queue, mac::TXQ_STRIDE);
        let ackf = if ack { crate::p2p::PLCP0_ACK_NORMAL } else { 0 };
        mmio::write32(plcp, plcp0_for_desc(desc_addr) | ackf);
    }

    /// Poll each hardware queue for completion and, if done, clear the state and
    /// free the slot (read the per-queue status block, then write `1<<queue` to
    /// the completion-clear register). Returns `true` if a completion was
    /// serviced.
    ///
    /// # Safety
    /// MMIO; MAC must be initialized.
    pub unsafe fn service_completions(&mut self) -> bool {
        let mut serviced = false;
        for queue in 0..HW_TXQ_COUNT {
            let status = mac::txq_reg(mac::TXQ_STATUS_BASE, queue, mac::TXQ_STATUS_STRIDE);
            // Bit[20] (0x100000) is the "transmitted" flag in the status word.
            if mmio::read32(status) & 0x0010_0000 != 0 {
                // Clear the completion for this queue: write `1<<queue`.
                mmio::write32(mac::TXQ_COMPLETE_CLR, 1 << queue);
                for i in 0..N {
                    if self.slots[i].owned_by_hw && self.slots[i].queue == queue {
                        self.on_complete(i);
                    }
                }
                serviced = true;
            }
        }
        serviced
    }
}

impl<const N: usize> Default for TxRing<N> {
    fn default() -> Self {
        Self::new()
    }
}

/// Whether queue `queue`'s last arm has completed (the TX state machine's completed-queue
/// bitmap, `TXQ_STATE_B` bit `queue`, queues 0-3).
///
/// # Safety
/// MMIO; the MAC must be initialized.
pub unsafe fn txq_completed(queue: usize) -> bool {
    queue < 4 && mmio::read32(mac::TXQ_STATE_B) & (1 << queue) != 0
}

/// Queue `queue`'s completion result word (PMD); decode with `p2p::tx_status`.
///
/// # Safety
/// MMIO; the MAC must be initialized.
pub unsafe fn txq_result(queue: usize) -> u32 {
    mmio::read32(mac::txq_reg(mac::TXQ_PMD_BASE, queue, mac::TXQ_STATUS_STRIDE))
}

/// Queue `queue`'s FTM timestamp words (t1, t4 of its last ACKed frame; decode with
/// `ftm::TxFtm::decode`): three loads, read right after the completion poll saw the frame
/// done, before anything else is armed on the queue.
///
/// # Safety
/// MMIO; the MAC must be initialized.
pub unsafe fn txq_ftm_words(queue: usize) -> [u32; 3] {
    let b = mac::txq_reg(mac::TXQ_FTM_BASE, queue, mac::TXQ_STATUS_STRIDE);
    [mmio::read32(b), mmio::read32(b + 4), mmio::read32(b + 8)]
}

/// Clear queue `queue`'s completed bit (`hal_mac_clr_txq_state(2, queue)`).
///
/// # Safety
/// MMIO; the MAC must be initialized.
pub unsafe fn txq_clear(queue: usize) {
    if queue < 4 {
        mmio::write32(mac::TXQ_CLR_STATE_B, mmio::read32(mac::TXQ_CLR_STATE_B) | (1 << queue));
    }
}

/// Whether queue `queue` is in the MAC's TX-timeout state (`hal_mac_get_txq_state(1, ..)`:
/// `TXQ_STATE_A` bit `16 + queue`, queues 0-3).
///
/// # Safety
/// MMIO; the MAC must be initialized.
pub unsafe fn txq_timed_out(queue: usize) -> bool {
    queue < 4 && mmio::read32(mac::TXQ_STATE_A) & (1 << (16 + queue)) != 0
}

/// Queue recoveries by [`txq_prepare`]: `[0]` found the TX-timeout bit set, `[1]` found the
/// previous arm never taken.
static TXQ_UNSTICKS: [AtomicU32; 2] = [AtomicU32::new(0), AtomicU32::new(0)];

/// [`txq_prepare`]'s recovery counts: (TX-timeout bit set, previous arm never taken).
pub fn txq_unsticks() -> (u32, u32) {
    (TXQ_UNSTICKS[0].load(Ordering::Relaxed), TXQ_UNSTICKS[1].load(Ordering::Relaxed))
}

/// Take hardware queue `queue` out of a hung state, the vendor's TX-timeout service
/// (libpp `lmacProcessTxTimeout`): `lmacDisableTransmit` (hold the TX engine with the CCA
/// override, `delay` ~16 us, invalidate the queue's PLCP0, restore the override, and disable the queue
/// if it was still armed), then `hal_mac_clr_txq_state(1, queue)` and our completed bit.
/// The next [`TxRing::arm_ex`] / [`TxRing::arm`] re-enables the queue with a fresh PLCP0.
///
/// The vendor runs this from the MAC interrupt. This driver polls and never did, so a
/// queue that hit a TX timeout stayed in that state: PLCP0's valid bit never cleared,
/// nothing armed afterwards was ever taken, and the STA uplink and the mesh both went
/// silent until a reset (c6-711f48 in train 336, txr ok frozen with every attempt
/// reporting no completion).
///
/// # Safety
/// MMIO; the MAC must be initialized.
pub unsafe fn txq_unstick(queue: usize, delay: impl FnOnce()) {
    if queue >= 4 {
        return;
    }
    let cca = mmio::read32(mac::TX_CCA);
    mmio::write32(mac::TX_CCA, cca | 0xc000_0000);
    delay();
    let plcp = mac::txq_reg(mac::TXQ_PLCP0_BASE, queue, mac::TXQ_STRIDE);
    let v = mmio::read32(plcp);
    mmio::write32(plcp, v & !PLCP0_VALID);
    // The vendor releases to 0, its only setting; put back whatever was there (0 in
    // service), so an override someone else holds (the dev image's WIFI TXHOLD) stays.
    mmio::write32(mac::TX_CCA, cca);
    if v & PLCP0_VALID != 0 {
        mmio::write32(plcp, mmio::read32(plcp) & !PLCP0_ARM);
    }
    mmio::write32(mac::TXQ_COMPLETE_CLR, 1 << (16 + queue));
    txq_clear(queue);
}

/// Get queue `queue` ready for its next arm: wait up to `max_polls` for its previous arm
/// to be taken ([`TxRing::arm_pending`]); if the queue is in the TX-timeout state, or the
/// previous arm is still not taken, recover it with [`txq_unstick`]. True if it did.
///
/// A previous arm still pending after the bound used to be armed over, which left a hung
/// queue hung. The MAC takes an armed descriptor within one frame's airtime unless the
/// medium or the coexistence arbiter holds it off; past the bound that frame is dropped
/// either way, and invalidating it first is the vendor's way to do so.
///
/// # Safety
/// MMIO; the MAC must be initialized.
pub unsafe fn txq_prepare(queue: usize, max_polls: u32, delay: impl FnOnce()) -> bool {
    let which = if txq_timed_out(queue) {
        0
    } else {
        let mut polls = 0u32;
        while TxRing::<1>::arm_pending(queue) && polls < max_polls {
            polls += 1;
        }
        if !TxRing::<1>::arm_pending(queue) {
            return false;
        }
        1
    };
    txq_unstick(queue, delay);
    TXQ_UNSTICKS[which].fetch_add(1, Ordering::Relaxed);
    true
}

/// Compose the transmit frame for a management PDU into a bounded buffer: the
/// MLME builders already emit into a `Buf`; this just re-exports the pattern so
/// a caller can hand the bytes to [`TxRing::enqueue`] with zero allocation.
pub fn frame_bytes<const M: usize>(pdu: &Buf<M>) -> &[u8] {
    pdu.as_slice()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_frame_next_never_overwrites_the_frame_just_armed() {
        // Regression (DEVICE SILENT): ns_mac_send freed its slot straight after arm, so
        // the next frame was always copied into slot 0 — over the frame the MAC was still
        // transmitting. Consecutive loads must rotate through distinct buffers.
        let mut ring: TxRing<4> = TxRing::new();
        let mut seen = [usize::MAX; 8];
        for (k, s) in seen.iter_mut().enumerate() {
            let f = [k as u8; 40];
            let i = ring.load_frame_next(&f, 0).unwrap();
            ring.on_complete(i); // the driver frees immediately (no completion tracking)
            *s = i;
        }
        for w in seen.windows(2) {
            assert_ne!(w[0], w[1], "back-to-back frames shared a TX buffer: {seen:?}");
        }
        // Each slot is reused only every N submissions, and still holds its frame until then.
        assert_eq!(seen, [0, 1, 2, 3, 0, 1, 2, 3]);
        assert_eq!(ring.slots[3].buf[TX_HDR_LEN], 7);
        assert_eq!(ring.slots[2].buf[TX_HDR_LEN], 6);
    }

    #[test]
    fn set_rate_ex_at_rate_zero_writes_the_legacy_template() {
        // The P2P path at 1 Mb/s / default power must program the queue exactly like the
        // path every netstack frame has used since M1b.
        let mut ring: TxRing<2> = TxRing::new();
        let i = ring.load_frame_next(&[0xd0; 120], 0).unwrap();
        let regs = [0x600A_4D68, mac::TXQ_PLCP1_BASE, mac::TXQ_W2_BASE, mac::TXQ_W3_BASE,
                    mac::TXQ_PWR_BASE, mac::TXQ_HTSIG_BASE, mac::TXQ_W6_BASE, mac::TXQ_TXLEN_BASE,
                    mac::TXQ_PLCP2_BASE];
        mmio::test_reset();
        unsafe { ring.set_rate(i) };
        let legacy: Vec<_> = regs.iter().map(|&a| mmio::test_get(a)).collect();
        mmio::test_reset();
        unsafe { ring.set_rate_ex(i, 0, 0x14) };
        let ex: Vec<_> = regs.iter().map(|&a| mmio::test_get(a)).collect();
        assert_eq!(legacy, ex);
        // 6 Mb/s OFDM: the rate code in PLCP1, a 6 Mb/s ACK expected (the vendor's words).
        unsafe { ring.set_rate_ex(i, crate::p2p::RATE_6M, 0x14) };
        assert_eq!(mmio::test_get(mac::TXQ_PLCP1_BASE).unwrap(), 0xb000 | 124);
        assert_eq!(mmio::test_get(mac::TXQ_PLCP2_BASE).unwrap(), 0x0040_02c4);
    }

    #[test]
    fn atten_maps_to_power_byte_steps() {
        assert_eq!(pwr_for_atten_db(0), 0x14);
        assert_eq!(pwr_for_atten_db(10), 0x0C);
        assert_eq!(pwr_for_atten_db(20), 0x04);
        assert_eq!(pwr_for_atten_db(1), 0x13);
        assert_eq!(pwr_for_atten_db(25), 0);
        assert_eq!(pwr_for_atten_db(200), 0);
    }

    #[test]
    fn tx_atten_caps_both_submit_paths() {
        let mut ring: TxRing<2> = TxRing::new();
        let i = ring.load_frame_next(&[0xd0; 120], 0).unwrap();
        mmio::test_reset();
        set_tx_atten_db(10);
        unsafe { ring.set_rate(i) };
        assert_eq!(mmio::test_get(mac::TXQ_PWR_BASE).unwrap(), 0x1414_000C);
        unsafe { ring.set_rate_ex(i, 0, 0x14) };
        assert_eq!(mmio::test_get(mac::TXQ_PWR_BASE).unwrap(), 0x1414_000C);
        unsafe { ring.set_rate_ex(i, 0, 0x04) }; // a lower explicit power stays lower
        assert_eq!(mmio::test_get(mac::TXQ_PWR_BASE).unwrap(), 0x1414_0004);
        set_tx_atten_db(0);
        unsafe { ring.set_rate(i) };
        assert_eq!(mmio::test_get(mac::TXQ_PWR_BASE).unwrap(), 0x1414_0014);
    }

    #[test]
    fn arm_ex_sets_ack_type_only_when_asked() {
        let mut ring: TxRing<2> = TxRing::new();
        let i = ring.load_frame_next(&[0xd0; 40], 0).unwrap();
        let plcp = mac::txq_reg(mac::TXQ_PLCP0_BASE, 0, mac::TXQ_STRIDE);
        mmio::test_reset();
        unsafe { ring.arm_ex(i, false) };
        let no_ack = mmio::test_get(plcp).unwrap();
        assert_eq!(no_ack & 0x0700_0000, 0);
        assert_eq!(no_ack & PLCP0_ARM, PLCP0_ARM);
        unsafe { ring.arm_ex(i, true) };
        assert_eq!(mmio::test_get(plcp).unwrap(), no_ack | crate::p2p::PLCP0_ACK_NORMAL);
        // arm_ex clears the queue's completed bit first (hal_mac_clr_txq_state(2, q)).
        assert_eq!(mmio::test_get(mac::TXQ_CLR_STATE_B).unwrap() & 1, 1);
    }

    #[test]
    fn txq_unstick_replays_the_vendor_tx_timeout_service() {
        // Regression (c6-711f48, train 336): queue 0 hit a TX timeout and stayed there,
        // PLCP0 valid never cleared, so no later arm was taken. The recovery must hold the
        // TX engine (CCA override 3) while it invalidates the queue, release it, disable
        // the still-armed queue, and clear the queue's timeout and completed state.
        for q in [0usize, 1] {
            mmio::test_reset();
            let plcp = mac::txq_reg(mac::TXQ_PLCP0_BASE, q, mac::TXQ_STRIDE);
            mmio::test_seed(plcp, PLCP0_MARKER | PLCP0_ARM | 0x1234);
            mmio::test_seed(mac::TX_CCA, 0x0000_5a5a);
            mmio::test_seed(mac::TXQ_STATE_A, 1 << (16 + q));
            assert!(unsafe { txq_timed_out(q) });
            let mut held = false;
            unsafe {
                txq_unstick(q, || {
                    held = mmio::read32(mac::TX_CCA) >> 30 == 3 && mmio::read32(plcp) & PLCP0_VALID != 0;
                })
            };
            assert!(held, "the delay runs with the CCA override on, before the invalidate");
            assert_eq!(mmio::test_get(plcp).unwrap(), PLCP0_MARKER | 0x1234, "queue {q}: invalid + disabled");
            assert_eq!(mmio::test_get(mac::TX_CCA).unwrap(), 0x0000_5a5a, "override released, rest kept");
            assert_eq!(mmio::test_get(mac::TXQ_COMPLETE_CLR).unwrap(), 1 << (16 + q));
            assert_eq!(mmio::test_get(mac::TXQ_CLR_STATE_B).unwrap() & (1 << q), 1 << q);
            // An override that was already on before the recovery is left on.
            mmio::test_seed(mac::TX_CCA, 0xc000_0001);
            unsafe { txq_unstick(q, || ()) };
            assert_eq!(mmio::test_get(mac::TX_CCA).unwrap(), 0xc000_0001);
            // A fresh arm re-enables the queue.
            let mut ring: TxRing<2> = TxRing::new();
            let i = ring.load_frame_next(&[0xd0; 40], q).unwrap();
            unsafe { ring.arm_ex(i, true) };
            assert_eq!(mmio::test_get(plcp).unwrap() & PLCP0_ARM, PLCP0_ARM);
        }
    }

    #[test]
    fn txq_prepare_recovers_a_hung_queue_and_leaves_a_healthy_one() {
        let plcp = mac::txq_reg(mac::TXQ_PLCP0_BASE, 0, mac::TXQ_STRIDE);
        // Healthy: the previous arm was taken (valid clear), no timeout: nothing written.
        mmio::test_reset();
        mmio::test_seed(plcp, PLCP0_MARKER | 0x8000_0000);
        let before = txq_unsticks();
        assert!(!unsafe { txq_prepare(0, 1000, || panic!("no recovery on a healthy queue")) });
        assert_eq!(mmio::test_get(mac::TXQ_COMPLETE_CLR), None);
        assert_eq!(mmio::test_get(plcp).unwrap(), PLCP0_MARKER | 0x8000_0000);

        // The previous arm never taken (the stall's signature): recovered after the bound.
        mmio::test_reset();
        mmio::test_seed(plcp, PLCP0_MARKER | PLCP0_ARM);
        let mut delayed = 0;
        assert!(unsafe { txq_prepare(0, 1000, || delayed += 1) });
        assert_eq!(delayed, 1);
        assert_eq!(mmio::test_get(plcp).unwrap() & PLCP0_ARM, 0);
        assert!(txq_unsticks().1 > before.1);

        // The TX-timeout bit set: recovered at once, whatever PLCP0 says.
        mmio::test_reset();
        mmio::test_seed(plcp, PLCP0_MARKER | 0x8000_0000);
        mmio::test_seed(mac::TXQ_STATE_A, 1 << 16);
        assert!(unsafe { txq_prepare(0, 0, || ()) });
        assert_eq!(mmio::test_get(mac::TXQ_COMPLETE_CLR).unwrap(), 1 << 16);
        assert!(txq_unsticks().0 > before.0);

        // Another queue's timeout bit is not this queue's.
        mmio::test_reset();
        mmio::test_seed(mac::TXQ_STATE_A, 1 << 17);
        assert!(!unsafe { txq_timed_out(0) });
        assert!(unsafe { txq_timed_out(1) });
        assert!(!unsafe { txq_timed_out(4) });
    }

    #[test]
    fn arm_pending_reads_plcp0_valid_bit() {
        let plcp = mac::txq_reg(mac::TXQ_PLCP0_BASE, 0, mac::TXQ_STRIDE);
        unsafe {
            mmio::write32(plcp, PLCP0_MARKER | PLCP0_ARM | 0x1234);
            assert!(TxRing::<4>::arm_pending(0));
            mmio::write32(plcp, PLCP0_MARKER | 0x8000_0000 | 0x1234); // taken: valid cleared
            assert!(!TxRing::<4>::arm_pending(0));
        }
    }

    #[test]
    fn enqueue_is_bounded_backpressure() {
        let mut ring: TxRing<2> = TxRing::new();
        assert_eq!(ring.enqueue(&[0xaa; 64], 0).unwrap(), 0);
        assert_eq!(ring.enqueue(&[0xbb; 64], 1).unwrap(), 1);
        // pool full (N=2): a third enqueue is refused, not allocated.
        assert!(ring.enqueue(&[0xcc; 64], 2).is_err());
        assert_eq!(ring.in_flight(), 2);
        // hardware completes slot 0 -> it returns to the pool and a new frame fits.
        ring.on_complete(0);
        assert_eq!(ring.in_flight(), 1);
        assert!(ring.enqueue(&[0xdd; 64], 0).is_ok());
    }

    #[test]
    fn enqueue_refuses_oversize_and_bad_queue() {
        let mut ring: TxRing<1> = TxRing::new();
        assert!(ring.enqueue(&[0u8; MAX_FRAME + 1], 0).is_err()); // too long
        assert!(ring.enqueue(&[0u8; 32], HW_TXQ_COUNT).is_err()); // bad AC
        assert_eq!(ring.in_flight(), 0);
    }

    #[test]
    fn completion_frees_only_matching_queue() {
        let mut ring: TxRing<3> = TxRing::new();
        ring.enqueue(&[1; 10], 0).unwrap();
        ring.enqueue(&[2; 10], 1).unwrap();
        ring.enqueue(&[3; 10], 0).unwrap();
        assert_eq!(ring.in_flight(), 3);
        // simulate: hardware queue 0 completed both its frames.
        for i in 0..3 {
            if ring.slots[i].owned_by_hw && ring.slots[i].queue == 0 {
                ring.on_complete(i);
            }
        }
        assert_eq!(ring.in_flight(), 1); // only the queue-1 frame remains
    }

    #[test]
    fn init_tx_sets_conf_and_enable_registers() {
        use crate::regs::mmio;
        mmio::test_reset();
        unsafe { TxRing::<2>::init_tx() };
        // TX rate/duration config: low 16 bits kept, rate field set.
        assert_eq!(mmio::test_get(mac::TX_CONF0).unwrap(), 0x0500_0000);
        assert_eq!(mmio::test_get(mac::TX_CONF1).unwrap(), 0x0500_0000);
        // Global TXQ enable bits asserted.
        assert_eq!(mmio::test_get(mac::TXQ_ENABLE).unwrap() & 0x11, 0x11);
    }

    #[test]
    fn load_frame_prepends_tx_header_with_length() {
        let mut ring: TxRing<2> = TxRing::new();
        let frame = [0x40u8, 0x00, 0x00, 0x00]; // a 4-byte "802.11 frame"
        let idx = ring.load_frame(&frame, 0).unwrap();
        // Buffer = 8-byte header + frame; header byte0 = 802.11 length.
        assert_eq!(ring.slots[idx].len, TX_HDR_LEN + 4);
        assert_eq!(ring.slots[idx].frame_len_802, 4);
        assert_eq!(ring.slots[idx].buf[0], 4); // length in header byte0
        assert_eq!(&ring.slots[idx].buf[TX_HDR_LEN..TX_HDR_LEN + 4], &frame);
        // A frame that would overflow the slot with the header is refused.
        assert!(ring.load_frame(&[0u8; MAX_FRAME], 0).is_err());
    }

    #[test]
    fn plcp0_encodes_descriptor_address_like_silicon() {
        // M1a: the vendor armed q0 with PLCP0=0xc06338cc for a descriptor at
        // 0x408338cc. Our encoder must reproduce that exactly.
        assert_eq!(plcp0_for_desc(0x4083_38cc), 0xc063_38cc);
        // Marker + arm bits always present; low 19 bits are the SRAM offset.
        let p = plcp0_for_desc(0x4080_0000);
        assert_eq!(p & 0xC000_0000, 0xC000_0000); // arm bits
        assert_eq!(p & 0x0060_0000, 0x0060_0000); // marker
        assert_eq!(p & 0x7_ffff, 0); // offset 0 for the base address
    }

    #[test]
    fn per_queue_register_addresses_stride_down() {
        // TX per-queue blocks stride *down* by the stride as the queue index
        // rises.
        assert_eq!(mac::txq_reg(mac::TXQ_PLCP0_BASE, 0, mac::TXQ_STRIDE), 0x600A_4D6C);
        assert_eq!(mac::txq_reg(mac::TXQ_PLCP0_BASE, 1, mac::TXQ_STRIDE), 0x600A_4D5C);
    }

    /// Queue 0 of every per-queue TX word set_rate/set_rate_ex/completion touch, then
    /// queue 1, as (PLCP1, W2, W3, PWR, HTSIG, W6, TXLEN, PLCP2, STATUS, PMD, FTM).
    fn tx_block(q: usize) -> [usize; 11] {
        let s = mac::TXQ_STATUS_STRIDE;
        [mac::TXQ_PLCP1_BASE, mac::TXQ_W2_BASE, mac::TXQ_W3_BASE, mac::TXQ_PWR_BASE,
         mac::TXQ_HTSIG_BASE, mac::TXQ_W6_BASE, mac::TXQ_TXLEN_BASE, mac::TXQ_PLCP2_BASE,
         mac::TXQ_STATUS_BASE, mac::TXQ_PMD_BASE, mac::TXQ_FTM_BASE]
            .map(|b| mac::txq_reg(b, q, s))
    }

    #[cfg(not(esp32c5))]
    #[test]
    fn c6_tx_block_is_the_silicon_validated_map() {
        // The C6 addresses every netstack frame has gone out on since M1b.
        assert_eq!(tx_block(0), [0x600A_5488, 0x600A_548C, 0x600A_5490, 0x600A_54AC, 0x600A_54B0,
                                 0x600A_54B4, 0x600A_54B8, 0x600A_54BC, 0x600A_54E0, 0x600A_54E8,
                                 0x600A_54F0]);
        assert_eq!(mac::txq_reg(mac::TXQ_STATUS_BASE, 1, mac::TXQ_STATUS_STRIDE), 0x600A_546C);
        assert_eq!(mac::txq_reg(mac::TXQ_FTM_BASE, 1, mac::TXQ_STATUS_STRIDE), 0x600A_547C);
        assert_eq!((mac::TX_CONF0, mac::TX_CONF1, mac::TXQ_ENABLE),
                   (0x600A_40F8, 0x600A_40FC, 0x600A_4110));
    }

    #[cfg(esp32c5)]
    #[test]
    fn c5_tx_block_matches_the_c5_libpp() {
        // Each address is the one the same libpp function uses on the C5 (IDF v5.5.4):
        // mac_tx_set_plcp1 0x54B0, hal_he_set_tx_protection 0x54B4, hal_set_tx_pti 0x54B8,
        // hal_mac_tx_set_ppdu 0x54D8, mac_tx_set_htsig 0x54DC, mac_tx_set_len 0x54E4,
        // mac_tx_set_plcp2 0x54E8, hal_mac_get_txq_complete 0x550C, hal_mac_get_txq_pmd
        // 0x5514, lmac_record_txtime 0x551C; `li -120` = stride 0x78 in all of them.
        assert_eq!(tx_block(0), [0x600A_54B0, 0x600A_54B4, 0x600A_54B8, 0x600A_54D8, 0x600A_54DC,
                                 0x600A_54E0, 0x600A_54E4, 0x600A_54E8, 0x600A_550C, 0x600A_5514,
                                 0x600A_551C]);
        assert_eq!(tx_block(1)[0], 0x600A_54B0 - 0x78);
        // mac_txrx_init: the C6's 0x40F8/0x40FC/0x4110 are 0x40FC/0x4100/0x4114 on the C5.
        assert_eq!((mac::TX_CONF0, mac::TX_CONF1, mac::TXQ_ENABLE),
                   (0x600A_40FC, 0x600A_4100, 0x600A_4114));
        // The hung-queue recovery (`txq_unstick`) stays outside the shifted blocks: the C5's
        // hal_mac_tx_set_cca, hal_mac_get/clr_txq_state, hal_mac_set_txq_invalid and
        // hal_mac_txq_disable access the same words and bits as the C6's.
        assert_eq!((mac::TX_CCA, mac::TXQ_STATE_A, mac::TXQ_COMPLETE_CLR, mac::TXQ_CLR_STATE_B),
                   (0x600A_4C5C, 0x600A_4CB0, 0x600A_4CAC, 0x600A_4CB4));
        assert_eq!((mac::TXQ_PLCP0_BASE, mac::TXQ_STRIDE), (0x600A_4D6C, 0x10));
    }

    #[test]
    fn tx_blocks_of_adjacent_queues_never_overlap() {
        // Queue q's words all lie above queue q+1's: a wrong stride would alias them.
        for q in 0..HW_TXQ_COUNT - 1 {
            let lo = *tx_block(q).iter().min().unwrap();
            let hi_next = *tx_block(q + 1).iter().max().unwrap();
            assert!(hi_next < lo + mac::TXQ_STATUS_STRIDE, "queue {q}");
            assert!(tx_block(q + 1).iter().all(|a| !tx_block(q).contains(a)), "queue {q}");
        }
    }
}
