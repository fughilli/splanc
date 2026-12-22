//! The MAC/PHY register map and low-level access primitives. The addresses come
//! from the per-SoC table in [`crate::soc`] (ESP32-C6 by default, C3 with the
//! `esp32c3` feature).
//!
//! The PHY reaches the radio hardware through two buses, and the lower-MAC
//! through direct MMIO. This module exposes all three access paths:
//!
//! * [`mmio`] — plain volatile 32-bit MMIO (MAC/HAL registers).
//! * [`pbus`] — the baseband/PHY register bus (force-mode + banked readback).
//! * [`i2c_rf`] — the analog I²C master to the RF synthesizer / BBPLL / bias.
//!
//! Register addresses and the PBUS/I²C command encodings are given as typed
//! constants so the higher layers can address the hardware directly.

/// Raw volatile MMIO. Safe wrappers live in the peripheral modules.
pub mod mmio {
    /// # Safety
    /// `addr` must be a valid peripheral register address.
    #[cfg(not(test))]
    #[inline(always)]
    pub unsafe fn read32(addr: usize) -> u32 {
        core::ptr::read_volatile(addr as *const u32)
    }

    /// # Safety
    /// `addr` must be a valid peripheral register address.
    #[cfg(not(test))]
    #[inline(always)]
    pub unsafe fn write32(addr: usize, val: u32) {
        core::ptr::write_volatile(addr as *mut u32, val)
    }

    // On the host test build there is no memory-mapped peripheral, so record
    // reads/writes into a per-thread register file. This lets the MAC MMIO paths
    // (bring-up, RX/TX ring install) be unit-tested against the reconstructed
    // register map instead of touching a real address (which would segfault).
    #[cfg(test)]
    thread_local! {
        static REGS: std::cell::RefCell<std::collections::BTreeMap<usize, u32>> =
            const { std::cell::RefCell::new(std::collections::BTreeMap::new()) };
    }

    /// # Safety
    /// Test stub — no real hardware access.
    #[cfg(test)]
    pub unsafe fn read32(addr: usize) -> u32 {
        REGS.with(|r| *r.borrow().get(&addr).unwrap_or(&0))
    }

    /// # Safety
    /// Test stub — no real hardware access.
    #[cfg(test)]
    pub unsafe fn write32(addr: usize, val: u32) {
        REGS.with(|r| {
            r.borrow_mut().insert(addr, val);
        });
    }

    /// Test helpers: reset the recorded register file, seed a register, or read
    /// back what a driver wrote.
    #[cfg(test)]
    pub fn test_reset() {
        REGS.with(|r| r.borrow_mut().clear());
    }
    #[cfg(test)]
    pub fn test_seed(addr: usize, val: u32) {
        REGS.with(|r| {
            r.borrow_mut().insert(addr, val);
        });
    }
    #[cfg(test)]
    pub fn test_get(addr: usize) -> Option<u32> {
        REGS.with(|r| r.borrow().get(&addr).copied())
    }
}

/// Register banks in the ESP32-C6 MODEM block. Every WiFi PHY/MAC register lives
/// in the `0x600A_xxxx` range.
/// MODEM_SYSCON (`0x600A_9800`): the modem's clock gates and block resets.
pub mod modem_syscon {
    /// `MODEM_SYSCON_MODEM_RST_CONF`.
    pub const RST_CONF: usize = crate::soc::active::MODEM_RST_CONF;
    /// The Wi-Fi baseband's reset (bit 8). A pulse leaves the TX/RX tick phase in the FTM
    /// "41" state on every device (docs/design/mesh-ftm.md §7, S2), with the link up.
    pub const RST_WIFIBB: u32 = crate::soc::active::MODEM_RST_WIFIBB;
}

pub mod banks {
    // PHY RF / analog / gain / power-detect / bias, plus the PBUS-adjacent regs.
    pub const PHY_RF: usize = crate::soc::active::PHY_RF;
    // PHY baseband.
    pub const PHY_BB: usize = crate::soc::active::PHY_BB;
    // WiFi MAC (RX descriptor ring, crypto, interrupts, TX power).
    pub const WIFI_MAC: usize = 0x600A_4000;
}

/// Named WiFi-MAC registers used by the RX/TX descriptor and interrupt paths.
pub mod mac {
    // MAC RX descriptor ring base pointer (W) and next-descriptor pointer (R).
    pub const RX_DSCR_BASE: usize = crate::soc::active::RX_DSCR_BASE;
    pub const RX_DSCR_NEXT: usize = crate::soc::active::RX_DSCR_NEXT;
    pub const RX_DSCR_LAST: usize = crate::soc::active::RX_DSCR_LAST;
    // MAC interrupt status (R) and clear (W1C).
    pub const INT_STATUS: usize = crate::soc::active::INT_STATUS;
    pub const INT_CLEAR: usize = crate::soc::active::INT_CLEAR;
    // Hardware crypto engine control words.
    pub const CRYPTO_CTRL0: usize = crate::soc::active::CRYPTO_CTRL0;
    pub const CRYPTO_CTRL1: usize = crate::soc::active::CRYPTO_CTRL1;

    // --- TX path ------------------------------------------------------------
    // The lower-MAC drives TX through per-queue register blocks whose address
    // strides *downward* as the queue index rises. The bases and strides below
    // are the start of each block (queue 0); field bits are annotated inline.

    // Per-queue PLCP0 / config word, addressed as `0x600a4d6c - queue*0x10`.
    // bits[31:30] = queue enable (enable: |0xc000_0000; invalidate: &!0x4000_0000).
    pub const TXQ_PLCP0_BASE: usize = crate::soc::active::TXQ_PLCP0_BASE;
    // Per-queue PLCP control word (buffer pointer / PPDU), `0x600a4d64 - queue*0x10`.
    pub const TXQ_PLCP_CTRL_BASE: usize = crate::soc::active::TXQ_PLCP_CTRL_BASE;
    pub const TXQ_STRIDE: usize = crate::soc::active::TXQ_STRIDE; // subtracted per queue index

    // TX completion clear: write `1<<queue` (or `1<<(queue+16)`) here.
    pub const TXQ_COMPLETE_CLR: usize = crate::soc::active::TXQ_COMPLETE_CLR;
    // TX error-state register: `1<<queue`.
    pub const TXQ_ERR_STATE: usize = crate::soc::active::TXQ_ERR_STATE;

    // TX state machine (okhsunrog/esp32c6-open-mac, `hal_mac_get_txq_state` /
    // `hal_mac_clr_txq_state`): STATE_B bits 0-3 = the completed-queue bitmap
    // `lmacProcessTxComplete` reads; a queue's bit is cleared by setting it in CLR_STATE_B.
    pub const TXQ_STATE_A: usize = crate::soc::active::TXQ_STATE_A;
    pub const TXQ_STATE_B: usize = crate::soc::active::TXQ_STATE_B;
    pub const TXQ_CLR_STATE_B: usize = TXQ_ERR_STATE;
    // Per-queue PMD / completion result, `0x600a54e8 - queue*0x74`: status nibble in bits
    // 12-15 (0 = success, 5 = ACK timeout), error code in 8-11 (`p2p::tx_status`).
    pub const TXQ_PMD_BASE: usize = crate::soc::active::TXQ_PMD_BASE;
    // Per-queue TX power/rate-duration word (`0x600a54ac - queue*0x74`): power bytes.
    pub const TXQ_PWR_BASE: usize = crate::soc::active::TXQ_PWR_BASE;

    // Per-queue completion/status block at `0x600a54e0 - queue*0x74`
    // (state/error bits read from offsets +0x0/+0x8/+0x14).
    pub const TXQ_STATUS_BASE: usize = crate::soc::active::TXQ_STATUS_BASE;
    pub const TXQ_STATUS_STRIDE: usize = crate::soc::active::TXQ_BLOCK_STRIDE; // subtracted per queue index
    // Per-queue FTM timestamp words at `0x600a54f0 - queue*0x74` (+0, +4, +8): the last
    // ACKed frame's TX stamp (t1) and its ACK's RX stamp (t4), latched by the MAC with no
    // enable (libpp `lmac_record_txtime`; decode in `ftm::TxFtm`).
    pub const TXQ_FTM_BASE: usize = crate::soc::active::TXQ_FTM_BASE;

    // TX duration/rate config words and the global TXQ enable.
    pub const TX_CONF0: usize = crate::soc::active::TX_CONF0; // &0xffff | 0x0500_0000
    pub const TX_CONF1: usize = crate::soc::active::TX_CONF1; // &0xffff | 0x0500_0000
    pub const TXQ_ENABLE: usize = crate::soc::active::TXQ_ENABLE; // |0x11

    /// Address of per-queue register `base - queue*stride` (TX blocks stride down).
    #[inline(always)]
    pub const fn txq_reg(base: usize, queue: usize, stride: usize) -> usize {
        base - queue * stride
    }
}

/// Baseband/PHY register bus: force-mode control and banked readback.
pub mod pbus {
    use super::mmio;

    // Control reg (address field = bits [20:11], mask 0x1ff800) and data reg.
    pub const CTRL: usize = crate::soc::active::PBUS_CTRL;
    pub const DATA: usize = crate::soc::active::PBUS_DATA;
    // Force-mode enable/latch registers.
    pub const FORCE_EN: usize = crate::soc::active::PBUS_FORCE_EN; // bit0 = force enable
    pub const FORCE_LATCH: usize = crate::soc::active::PBUS_FORCE_LATCH; // bit27 = force latch
    const FORCE_GATE: usize = crate::soc::active::PBUS_FORCE_GATE; // bit1 gates the analog settle poke
    const SETTLE: usize = crate::soc::active::PHY_SETTLE; // analog settle field (top byte 0x32)

    /// Enable or disable PBUS force-mode.
    ///
    /// `delay_us` provides the microsecond delays needed on the disable path
    /// while the analog blocks settle.
    pub fn force_mode(enable: bool, delay_us: impl Fn(u32)) {
        unsafe {
            if enable {
                // Clear the force latch (bit27), then assert force enable (bit0).
                mmio::write32(FORCE_LATCH, mmio::read32(FORCE_LATCH) & 0xf7ff_ffff);
                mmio::write32(FORCE_EN, mmio::read32(FORCE_EN) | 1);
                return;
            }
            // Deassert force enable (bit0), then set the force latch (bit27).
            mmio::write32(FORCE_EN, mmio::read32(FORCE_EN) & !1);
            mmio::write32(FORCE_LATCH, mmio::read32(FORCE_LATCH) | 0x0800_0000);
            if mmio::read32(FORCE_GATE) & 2 != 0 {
                delay_us(1);
                // Program the settle field (top byte = 0x32), let it settle,
                mmio::write32(SETTLE, mmio::read32(SETTLE) & 0x00ff_ffff | 0x3280_0000);
                delay_us(2);
                // then clear bit 23.
                mmio::write32(SETTLE, mmio::read32(SETTLE) & 0xff7f_ffff);
            }
        }
    }

    /// PBUS readback register address for a given `(bank, sel)` (ESP32-C3: ROM
    /// `rom_pbus_rd_addr` at 0x4003_9334, read off the badge; see soc.rs).
    #[cfg(feature = "esp32c3")]
    pub const fn rd_addr(bank: u32, sel: u32) -> usize {
        match bank {
            0 => 0x6000_6118,
            1 => if sel == 1 { 0x6000_6118 } else { 0x6000_611C },
            2 => 0x6000_611C,
            3 => 0x6000_6120,
            4 => if sel == 1 { 0x6000_6120 } else { 0x6000_6124 },
            _ => 0x6000_6124,
        }
    }

    /// PBUS readback register address for a given `(bank, sel)`.
    #[cfg(not(feature = "esp32c3"))]
    pub const fn rd_addr(bank: u32, sel: u32) -> usize {
        match bank {
            1 => 0x600A_0914,
            2 => if sel == 1 { 0x600A_0918 } else { 0x600A_091C },
            3 => 0x600A_091C,
            4 => if sel != 1 { 0x600A_0924 } else { 0x600A_0920 },
            0 => 0x600A_0920,
            _ => 0x600A_0924,
        }
    }

    /// Field shift for a given `(bank, sel)` (ESP32-C3: ROM `rom_pbus_rd_shift`, its
    /// jump table at 0x3FF1_A120).
    #[cfg(feature = "esp32c3")]
    pub const fn rd_shift(bank: u32, sel: u32) -> u32 {
        match bank {
            0 => 9,
            1 => if sel == 1 { 0 } else { 0x12 },
            2 => if sel == 1 { 9 } else { 0 },
            3 => if sel == 1 { 0x12 } else { 9 },
            4 => if sel == 1 { 0 } else { 9 },
            _ => 0,
        }
    }

    /// Field shift within the readback register for a given `(bank, sel)`.
    #[cfg(not(feature = "esp32c3"))]
    pub const fn rd_shift(bank: u32, sel: u32) -> u32 {
        match bank {
            0 => if sel == 1 { 0x12 } else { 9 },
            1 | 3 => if sel == 1 { 9 } else { 0 },
            5 => 9,
            2 | 4 => if sel == 1 { 0 } else { 0x12 },
            _ => 0,
        }
    }

    /// Read a PBUS field: `read(rd_addr) >> rd_shift` (caller masks to width).
    #[inline]
    pub fn read_field(bank: u32, sel: u32) -> u32 {
        unsafe { mmio::read32(rd_addr(bank, sel)) >> rd_shift(bank, sel) }
    }
}

/// Analog I²C master to the RF synthesizer / BBPLL / bias blocks.
///
/// Each I²C register block is reached through a per-block command register; a
/// read latches a command word and polls the busy bit until the data appears.
/// The write path is not yet implemented (see [`write`]).
pub mod i2c_rf {
    use super::mmio;

    // Per-block command register base: `0x600A_F800 + block*4`, plus the mask reg.
    pub const CMD_BASE: usize = crate::soc::active::I2C_RF_CMD_BASE;
    pub const MASK: usize = crate::soc::active::I2C_RF_MASK;
    const READ: u32 = 0x0400_0000; // bit26: read trigger (self-clears)
    const BUSY: u32 = 0x0200_0000; // bit25: busy, poll until clear

    /// Read RF I²C register `reg` in `block` for `host_id`:
    /// command = `reg<<8 | host_id | READ`; data returns in bits [23:16].
    pub fn read(host_id: u8, mask: u32, block: u32, reg: u8) -> u8 {
        unsafe {
            mmio::write32(MASK, !mask);
            let cmd = CMD_BASE + (block as usize) * 4;
            mmio::write32(cmd, ((reg as u32) << 8) | host_id as u32 | READ);
            while mmio::read32(cmd) & BUSY != 0 {}
            ((mmio::read32(cmd) >> 16) & 0xff) as u8
        }
    }

    /// RF I²C write. Not yet implemented: the write/data command-bit layout is
    /// still to be determined, so it is left as a stub rather than guessed.
    pub fn write(_host_id: u8, _block: u32, _reg: u8, _val: u8) {
        unimplemented!("RF-I2C write: command-bit layout not yet implemented")
    }
}
