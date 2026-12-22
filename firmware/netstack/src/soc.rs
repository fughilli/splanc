//! Per-SoC register table for the heapless MAC: ESP32-C6 and ESP32-C3.
//!
//! Every hardware address the lower MAC touches is named here once per SoC, and
//! [`active`] selects one set at compile time (crate feature `esp32c3`; the C6 is
//! the default). The C6 values are the ones the stack has always used. The C3
//! values were read from the same function in the C3 build of the vendor
//! libraries (libpp / libphy, arduino-esp32 IDF 5.5) as the C6 function that
//! touches the C6 register. Each C3 constant names that function; the full
//! method and the open items are in docs/design/c3-netstack-port.md.
//!
//! Confidence tags in the C3 comments:
//! * `[read]`: read directly from the named function's disassembly on both SoCs.
//! * `[hdr]`: from the SDK's soc/*_reg.h (not a Wi-Fi-private register).
//! * `[rom]`: read from the C3 mask ROM, dumped off a C3 with esptool (read-only).
//! * `[captured]`: read off a running C3 while the vendor driver transmits.
//! * `[measured]`: observed on a C3 running our code.
//! * `[infer]`: inferred from a neighbouring `[read]` register (same block, same
//!   shift); still to be confirmed (the C3 function is ROM-resident, or unused).
//!
//! The C3 heapless MAC is not live yet: the C3 player links the vendor link
//! layer (player_app/vendor_l2.h). These constants are the map for that port.

/// ESP32-C6 (the MODEM block at 0x600A_xxxx).
pub mod c6 {
    // ---- MAC: own address / BSSID filter --------------------------------------
    /// Own-MAC slot 0, low 4 bytes (`hal_mac_set_addr`); slot n at +8n.
    pub const MAC_ADDR_LO: usize = 0x600A_405C;
    /// Own-MAC slot 0, bytes 4-5 + bit16 enable (`hal_mac_set_addr`).
    pub const MAC_ADDR_HI: usize = 0x600A_4060;
    /// Own-MAC mask words: none on the C6 (0 = absent).
    pub const MAC_ADDR_MASK_LO: usize = 0;
    pub const MAC_ADDR_MASK_HI: usize = 0;
    /// BSSID slot 0 low word (`hal_mac_set_bssid`); slot n at +8n.
    pub const BSSID_LO: usize = 0x600A_4000;
    /// BSSID slot 0 bytes 4-5 + enable (`hal_mac_set_bssid`: bit31).
    pub const BSSID_HI: usize = 0x600A_4004;
    pub const BSSID_ENABLE_BIT: u32 = 1 << 31;
    /// BSSID mask words: none on the C6.
    pub const BSSID_MASK_LO: usize = 0;
    pub const BSSID_MASK_HI: usize = 0;

    // ---- MAC: RX DMA ---------------------------------------------------------
    pub const RX_CTRL: usize = 0x600A_4080; // bit31 = RX enable
    pub const RX_DSCR_BASE: usize = 0x600A_4084;
    pub const RX_DSCR_NEXT: usize = 0x600A_4088;
    pub const RX_DSCR_LAST: usize = 0x600A_408C;

    // ---- MAC: interrupts -----------------------------------------------------
    pub const INT_ENABLE: usize = 0x600A_4C40;
    pub const INT_STATUS: usize = 0x600A_4C48;
    pub const INT_CLEAR: usize = 0x600A_4C4C;

    // ---- MAC: crypto ---------------------------------------------------------
    pub const CRYPTO_CTRL0: usize = 0x600A_4800;
    pub const CRYPTO_CTRL1: usize = 0x600A_4804;
    pub const CRYPTO_KEY_VALID: usize = 0x600A_4814;
    /// Key-entry slot 0 (10 words; slot stride 40 B): `hal_crypto_set_key_entry`.
    pub const CRYPTO_KEY_SLOT0: usize = 0x600A_5800;

    // ---- MAC: TX queues ------------------------------------------------------
    /// PLCP0 / queue-valid word (`hal_mac_set_txq_invalid`), `- q*TXQ_STRIDE`.
    pub const TXQ_PLCP0_BASE: usize = 0x600A_4D6C;
    /// PPDU control (`hal_mac_tx_set_ppdu`, `hal_mac_tx_clr_mplen`). HE only.
    pub const TXQ_PLCP_CTRL_BASE: usize = 0x600A_4D64;
    /// Sequence/duration word (`hal_set_tx_pti`, `hal_mac_tx_config_edca`).
    pub const TXQ_PTI_BASE: usize = 0x600A_4D68;
    pub const TXQ_STRIDE: usize = 0x10;
    /// TX descriptor address field of PLCP0: `desc - SRAM_BASE` (`mac_tx_set_plcp0`).
    pub const TX_DESC_SRAM_BASE: u32 = 0x4080_0000;
    /// The constant field `mac_tx_set_plcp0` ORs into PLCP0.
    pub const PLCP0_MARKER: u32 = 0x0060_0000;
    pub const PLCP0_ADDR_MASK: u32 = 0x7_FFFF;

    /// Per-queue PHY words (`- q*TXQ_BLOCK_STRIDE`).
    pub const TXQ_PLCP1_BASE: usize = 0x600A_5488; // mac_tx_set_plcp1
    pub const TXQ_PLCP2_BASE: usize = 0x600A_54BC; // mac_tx_set_plcp2 / _txop_q
    pub const TXQ_PMD_BASE: usize = 0x600A_54E8; // hal_mac_get_txq_pmd
    pub const TXQ_STATUS_BASE: usize = 0x600A_54E0; // hal_mac_get_txq_complete
    pub const TXQ_FTM_BASE: usize = 0x600A_54F0; // lmac_record_txtime
    pub const TXQ_PWR_BASE: usize = 0x600A_54AC; // hal_mac_tx_set_ppdu
    pub const TXQ_BLOCK_STRIDE: usize = 0x74;

    /// TX state / clear (`hal_mac_get_txq_state`, `hal_mac_clr_txq_state`).
    pub const TXQ_STATE_A: usize = 0x600A_4CB0; // state 0 (bits 0-10), state 1 (bits 16-23)
    pub const TXQ_STATE_B: usize = 0x600A_4CB8; // state 2: completed-queue bitmap
    pub const TXQ_COMPLETE_CLR: usize = 0x600A_4CAC; // W: clear state 0/1
    pub const TXQ_ERR_STATE: usize = 0x600A_4CB4; // RMW: clear state 2

    // ---- MAC: datapath init (`hal_mac_init`, `mac_txrx_init`, `hal_init`) ------
    pub const MAC_INIT_RETENTION: usize = 0x600A_4CA8;
    pub const TX_CONF0: usize = 0x600A_40F8;
    pub const TX_CONF1: usize = 0x600A_40FC;
    pub const TX_CONF2: usize = 0x600A_4100;
    pub const TX_CONF3: usize = 0x600A_4104;
    pub const TXQ_ENABLE: usize = 0x600A_4110;
    pub const TX_CONF5: usize = 0x600A_4114;
    pub const MAC_CTRL_4C8C: usize = 0x600A_4C8C;
    pub const MAC_CTRL_4C98: usize = 0x600A_4C98;
    pub const MAC_CTRL_4C9C: usize = 0x600A_4C9C;
    pub const MAC_CTRL_4CA4: usize = 0x600A_4CA4;
    pub const MAC_CTRL_4C60: usize = 0x600A_4C60;
    pub const MAC_CTRL_4308: usize = 0x600A_4308;

    /// RX buffer: bytes of hardware RX vector before the 802.11 frame (measured).
    pub const RX_VECTOR_HDR: usize = 92;
    /// MAC DMA descriptor word0: size[13:0], length[27:14] (measured, M0b/M1a).
    pub const DESC_LEN_SHIFT: u32 = 14;
    pub const DESC_SIZE_MASK: u32 = 0x3fff;
    /// TX buffer: bytes of header before the 802.11 frame (M1b-measured).
    pub const TX_HDR_LEN: usize = 8;
    /// TX descriptor: on-air length field minus the buffer size (C6: equal).
    pub const TX_DESC_LEN_PAD: u32 = 0;

    // ---- TSF -------------------------------------------------------------------
    pub const TSF_NOW: usize = 0x600A_D000; // hal_now
    pub const TSF_CTRL: usize = 0x600A_D014; // hal_get_sta_tsf / tsf_hal_*
    pub const TSF_COUNT: usize = 0x600A_D020;

    // ---- PHY / RF ----------------------------------------------------------------
    pub const PHY_RF: usize = 0x600A_0000;
    pub const PHY_BB: usize = 0x600A_7000;
    pub const PBUS_CTRL: usize = 0x600A_08C8; // write_pbus_mem
    pub const PBUS_DATA: usize = 0x600A_08CC;
    pub const PBUS_FORCE_EN: usize = 0x600A_0904; // ram_pbus_force_mode
    pub const PBUS_FORCE_LATCH: usize = 0x600A_090C;
    pub const PBUS_RD_BASE: usize = 0x600A_0914; // ram_pbus_rd_addr: 0x914..0x924
    pub const PBUS_FORCE_GATE: usize = 0x600A_981C; // phy_wifi_enable_set
    pub const PHY_SETTLE: usize = 0x600A_702C; // phy_force_rx_gain_trig
    pub const I2C_RF_CMD_BASE: usize = 0x600A_F800; // ram_chip_i2c_readReg_org
    pub const I2C_RF_MASK: usize = 0x600A_F81C;

    // ---- SoC (non-modem) ---------------------------------------------------------
    pub const MODEM_RST_CONF: usize = 0x600A_9810; // MODEM_SYSCON_MODEM_RST_CONF
    pub const MODEM_RST_WIFIBB: u32 = 1 << 8;
    pub const WIFI_MAC_INTR_MAP: usize = 0x6001_0000; // INTMTX_CORE0_WIFI_MAC_INTR_MAP
    pub const SYSTIMER: usize = 0x6000_A000;
    pub const AES_BASE: usize = 0x6008_8000;
}

/// ESP32-C3 (Wi-Fi MAC at 0x6003_3000, FE at 0x6000_6000, NRX/BB at 0x6001_Cxxx).
pub mod c3 {
    // ---- MAC: own address / BSSID filter --------------------------------------
    /// `[read]` hal_mac_set_addr: `(0xc006608 + n) << 3` = 0x6003_3040 + 8n.
    pub const MAC_ADDR_LO: usize = 0x6003_3040;
    /// `[read]` hal_mac_set_addr: +4; bytes 4-5 only.
    pub const MAC_ADDR_HI: usize = 0x6003_3044;
    /// `[read]` hal_mac_set_addr also writes mask words: +0x20 = 0xFFFF_FFFF,
    /// +0x24 = 0xFFFF, then sets bit16 of +0x24: on the C3 the slot's valid bit is
    /// in the mask-high word (the C6 sets bit16 of MAC_ADDR_HI and has no mask).
    pub const MAC_ADDR_MASK_LO: usize = 0x6003_3060;
    pub const MAC_ADDR_MASK_HI: usize = 0x6003_3064;
    /// `[read]` hal_mac_set_bssid: lo at 0x6003_3000 + 8n.
    pub const BSSID_LO: usize = 0x6003_3000;
    /// `[read]` hal_mac_set_bssid: bytes 4-5 at 0x6003_3004 (&0xffff0000 | b4 | b5<<8).
    pub const BSSID_HI: usize = 0x6003_3004;
    /// `[read]` hal_mac_set_bssid: the enable is bit16 of the MASK_HI word
    /// (cleared first, then mask 0xFFFF | bit16), not bit31 of BSSID_HI as on the C6.
    pub const BSSID_ENABLE_BIT: u32 = 1 << 16;
    pub const BSSID_MASK_LO: usize = 0x6003_3020;
    pub const BSSID_MASK_HI: usize = 0x6003_3024;

    // ---- MAC: RX DMA ---------------------------------------------------------
    /// `[read]` hal_mac_rx_enable / _disable / ic_set_vif (C6 +0x80 -> C3 +0x84).
    pub const RX_CTRL: usize = 0x6003_3084;
    /// `[read]` hal_mac_rx_set_base.
    pub const RX_DSCR_BASE: usize = 0x6003_3088;
    /// `[read]` hal_mac_rx_read_rxdscrnext.
    pub const RX_DSCR_NEXT: usize = 0x6003_308C;
    /// `[read]` hal_mac_rx_read_rxdscrlast / hal_mac_rx_get_last_dscr.
    pub const RX_DSCR_LAST: usize = 0x6003_3090;

    // ---- MAC: interrupts -----------------------------------------------------
    /// `[read]` hal_init / hal_deinit / hal_sniffer_rx_set_promis.
    pub const INT_ENABLE: usize = 0x6003_3C34;
    /// `[read]` hal_mac_interrupt_get_event.
    pub const INT_STATUS: usize = 0x6003_3C3C;
    /// `[read]` hal_mac_interrupt_clr_event.
    pub const INT_CLEAR: usize = 0x6003_3C40;

    // ---- MAC: crypto ---------------------------------------------------------
    /// `[read]` hal_crypto_init / _enable / _disable (same offsets as the C6 block).
    pub const CRYPTO_CTRL0: usize = 0x6003_3800;
    pub const CRYPTO_CTRL1: usize = 0x6003_3804;
    /// `[read]` hal_crypto_clr_key_entry / hal_crypto_is_key_valid.
    pub const CRYPTO_KEY_VALID: usize = 0x6003_3814;
    /// `[read]` hal_crypto_set_key_entry / _clr_key_entry: 10 words at 0x6003_4400
    /// (identical code to the C6's, so the same 40 B slot stride).
    pub const CRYPTO_KEY_SLOT0: usize = 0x6003_4400;

    // ---- MAC: TX queues ------------------------------------------------------
    /// `[read]` hal_mac_txq_enable / _set_txq_invalid / _is_txq_enabled /
    /// mac_tx_set_plcp0: `(0xc0067a1 - q) << 3` = 0x6003_3D08 - 8q. Bits 31/30 are
    /// enable/valid as on the C6.
    pub const TXQ_PLCP0_BASE: usize = 0x6003_3D08;
    /// No C3 counterpart: the C3 has no HE PPDU word (no hal_mac_tx_clr_mplen, and
    /// its hal_mac_tx_set_ppdu has no such write). 0 = absent.
    pub const TXQ_PLCP_CTRL_BASE: usize = 0;
    /// `[read]` hal_set_tx_pti / hal_mac_tx_config_edca: 0x6003_3D04 - 8q.
    pub const TXQ_PTI_BASE: usize = 0x6003_3D04;
    pub const TXQ_STRIDE: usize = 0x8;
    /// `[read]` mac_tx_set_plcp0: PLCP0 = (desc & 0xFFFFF) | 0x0020_0000 (the C6 uses
    /// desc - 0x4080_0000 | 0x0060_0000). C3 DRAM 0x3FC8_0000.. fits in 20 bits.
    pub const TX_DESC_SRAM_BASE: u32 = 0;
    pub const PLCP0_MARKER: u32 = 0x0020_0000;
    pub const PLCP0_ADDR_MASK: u32 = 0xF_FFFF;

    /// `[read]` mac_tx_set_plcp1: 0x6003_42F8 - 76q (length in bits 0-11), and a
    /// one-bit word at +4 (0x6003_42FC).
    pub const TXQ_PLCP1_BASE: usize = 0x6003_42F8;
    /// `[read]` mac_tx_set_plcp2 / mac_tx_set_txop_q / hal_attenna_init.
    pub const TXQ_PLCP2_BASE: usize = 0x6003_4314;
    /// `[read]` hal_mac_get_txq_pmd / hal_mac_tx_is_cbw40. On the C3 this word is
    /// also the completion status: lmacProcessTxComplete calls hal_mac_get_txq_pmd
    /// where the C6 calls hal_mac_get_txq_complete (0x600A_54E0).
    pub const TXQ_PMD_BASE: usize = 0x6003_4320;
    pub const TXQ_STATUS_BASE: usize = TXQ_PMD_BASE;
    /// `[read]` lmac_record_txtime (C6 0x54F0/0x54F4 -> C3 0x4338/0x433C).
    pub const TXQ_FTM_BASE: usize = 0x6003_4338;
    /// Unresolved: the C6 writes the power word from hal_mac_tx_set_ppdu, which on
    /// the C3 is only calls (mac_tx_set_plcp0/1/2, _duration, _htsig, _txop_q, _pti).
    /// See the port doc (htsig writes 0x6003_4300 / 0x6003_4310). 0 = unresolved.
    pub const TXQ_PWR_BASE: usize = 0;
    /// `[read]` the `li -76; mul` in every per-queue accessor above.
    pub const TXQ_BLOCK_STRIDE: usize = 0x4C;

    /// `[read]` hal_mac_get_txq_state: state 0/1 at 0x6003_3CA8, state 2 at 0x6003_3CB0.
    pub const TXQ_STATE_A: usize = 0x6003_3CA8;
    pub const TXQ_STATE_B: usize = 0x6003_3CB0;
    /// `[read]` hal_mac_clr_txq_state. NOTE: on the C3 state 0/1 is cleared by a
    /// read-modify-write of the field (bits 0-10 / 16-23), not a plain write.
    pub const TXQ_COMPLETE_CLR: usize = 0x6003_3CA4;
    pub const TXQ_ERR_STATE: usize = 0x6003_3CAC;

    // ---- MAC: datapath init ------------------------------------------------------
    /// `[read]` hal_mac_init / hal_mac_deinit / hal_pm_unblock_txq.
    pub const MAC_INIT_RETENTION: usize = 0x6003_3CA0;
    /// `[read]` mac_txrx_init + hal_sniffer_rx_set_promis (C6 0x40F8..0x4104 ->
    /// C3 0x3100..0x310C, in the same order).
    pub const TX_CONF0: usize = 0x6003_3100;
    pub const TX_CONF1: usize = 0x6003_3104;
    pub const TX_CONF2: usize = 0x6003_3108;
    pub const TX_CONF3: usize = 0x6003_310C;
    /// `[read]` mac_txrx_init (C6 0x4110/0x4114 -> C3 0x3114/0x3118, same values).
    pub const TXQ_ENABLE: usize = 0x6003_3114;
    pub const TX_CONF5: usize = 0x6003_3118;
    /// `[read]` mac_txrx_init / hal_init / hal_enable_extern_coex.
    pub const MAC_CTRL_4C8C: usize = 0x6003_3C6C;
    /// `[read]` mac_txrx_init (C6 4C98 &~8 -> C3 3C74 &~8).
    pub const MAC_CTRL_4C98: usize = 0x6003_3C74;
    /// `[read]` mac_txrx_init (|3).
    pub const MAC_CTRL_4C9C: usize = 0x6003_3C78;
    /// `[read]` mac_txrx_init (&~0xF0 | 0x40).
    pub const MAC_CTRL_4CA4: usize = 0x6003_3C94;
    /// `[read]` mac_txrx_init (|0x7fff0000 ...).
    pub const MAC_CTRL_4C60: usize = 0x6003_3C54;
    /// `[read]` mac_txrx_init / hal_deinit (|2).
    pub const MAC_CTRL_4308: usize = 0x6003_32B8;

    /// `[measured]` on the badge: beacons and action frames start at offset 48 of the
    /// reaped buffer (the C6's vector is 92 B). The vector layout differs too.
    pub const RX_VECTOR_HDR: usize = 48;
    /// `[measured]` MAC DMA descriptor word0 is the classic lldesc: size[11:0],
    /// length[23:12] (a beacon reaped with the C6's 14-bit split read a quarter length).
    pub const DESC_LEN_SHIFT: u32 = 12;
    pub const DESC_SIZE_MASK: u32 = 0xfff;
    /// `[measured]` TX buffer header before the 802.11 frame (C6: 8 B).
    pub const TX_HDR_LEN: usize = 0;
    /// `[captured]` the vendor's TX descriptors carry length = size + 4 (the FCS):
    /// `c005a056` for an 86-byte buffer whose PLCP1 length is 90.
    pub const TX_DESC_LEN_PAD: u32 = 4;

    // ---- TSF -------------------------------------------------------------------
    /// `[read]` hal_now / esp_wifi_internal_get_mac_clock_time / lmacAdjustTimestamp.
    pub const TSF_NOW: usize = 0x6003_5000;
    /// `[read]` hal_get_sta_tsf / hal_get_tsf_time / tsf_hal_get_counter_value.
    pub const TSF_CTRL: usize = 0x6003_500C;
    pub const TSF_COUNT: usize = 0x6003_5018;

    // ---- PHY / RF ----------------------------------------------------------------
    /// `[hdr]` DR_REG_FE_BASE (C6 PHY_RF 0x600A_0000 plays this role for PBUS).
    pub const PHY_RF: usize = 0x6000_6000;
    /// `[hdr]` DR_REG_NRX_BASE page (0x6001_CC00 is NRX; 0x6001_C000 the BB page).
    pub const PHY_BB: usize = 0x6001_C000;
    /// `[rom]` rom_write_gain_mem (ROM 0x4003_BA64, read off the badge): data to
    /// 0x6000_60CC, then ctrl to 0x6000_60C8, as the C6's write_gain_mem_new.
    pub const PBUS_CTRL: usize = 0x6000_60C8;
    pub const PBUS_DATA: usize = 0x6000_60CC;
    /// `[read]` ram_pbus_force_mode (C6 0x0904/0x090C -> C3 0x6104/0x610C).
    pub const PBUS_FORCE_EN: usize = 0x6000_6104;
    pub const PBUS_FORCE_LATCH: usize = 0x6000_610C;
    /// `[rom]` rom_pbus_rd_addr (ROM 0x4003_9334): 0x6000_6118..0x6000_6124, with a
    /// different (bank, sel) mapping from the C6's (regs::pbus::rd_addr / rd_shift).
    pub const PBUS_RD_BASE: usize = 0x6000_6118;
    /// `[read]` phy_wifi_enable_set / ram_pbus_force_mode (SYSCON+0xC on the C3).
    pub const PBUS_FORCE_GATE: usize = 0x6002_600C;
    /// `[read]` phy_force_rx_gain_trig / phy_force_rx_gain / ram_pbus_force_mode.
    pub const PHY_SETTLE: usize = 0x6001_C02C;
    /// `[rom]` the ROM I2C write routine (jump-table rom_i2c_readReg's neighbour at
    /// 0x4003_9170): cmd word at `(0x1800_3800 + block) << 2` = 0x6000_E000 + 4*block;
    /// busy = bit25; write = host | reg<<8 | data<<16 | 0x0500_0000.
    pub const I2C_RF_CMD_BASE: usize = 0x6000_E000;
    /// `[infer]` CMD_BASE + 0x1C, as on the C6 (0x600A_F81C).
    pub const I2C_RF_MASK: usize = 0x6000_E01C;

    // ---- SoC (non-modem) ---------------------------------------------------------
    /// `[hdr]` SYSCON_WIFI_RST_EN_REG; SYSTEM_WIFIBB_RST = bit0 (C6: MODEM_RST_CONF bit8).
    pub const MODEM_RST_CONF: usize = 0x6002_6018;
    pub const MODEM_RST_WIFIBB: u32 = 1 << 0;
    /// `[hdr]` INTERRUPT_CORE0_MAC_INTR_MAP_REG (DR_REG_INTERRUPT_BASE + 0).
    pub const WIFI_MAC_INTR_MAP: usize = 0x600C_2000;
    /// `[hdr]` DR_REG_SYSTIMER_BASE (same register layout as the C6's).
    pub const SYSTIMER: usize = 0x6002_3000;
    /// `[hdr]` DR_REG_AES_BASE; clock/reset in SYSTEM_PERIP_CLK_EN1 / _RST_EN1 bit1
    /// (0x600C_0014 / 0x600C_001C), not PCR.
    pub const AES_BASE: usize = 0x6003_A000;
}

#[cfg(not(feature = "esp32c3"))]
pub use c6 as active;
#[cfg(feature = "esp32c3")]
pub use c3 as active;

#[cfg(test)]
mod tests {
    use super::*;

    /// The C6 table is exactly what the stack used before the table existed.
    #[test]
    fn c6_matches_the_original_map() {
        assert_eq!(c6::RX_DSCR_BASE, 0x600A_4084);
        assert_eq!(c6::INT_CLEAR, 0x600A_4C4C);
        assert_eq!(c6::TXQ_PLCP0_BASE - 1 * c6::TXQ_STRIDE, 0x600A_4D5C);
        assert_eq!(c6::TXQ_STATUS_BASE - 1 * c6::TXQ_BLOCK_STRIDE, 0x600A_546C);
    }

    /// C3 per-queue strides as read from the vendor accessors.
    #[test]
    fn c3_queue_strides() {
        assert_eq!(c3::TXQ_PLCP0_BASE - 1 * c3::TXQ_STRIDE, 0x6003_3D00);
        assert_eq!(c3::TXQ_PMD_BASE - 1 * c3::TXQ_BLOCK_STRIDE, 0x6003_42D4);
    }
}
