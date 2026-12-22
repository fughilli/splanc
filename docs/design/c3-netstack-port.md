# Porting the heapless MAC to the ESP32-C3

Status: register map in progress. The C3 player (the LED badge) runs the netstack
from ARP/IP up over the vendor Wi-Fi driver's 802.3 seam
(`firmware/player_app/vendor_l2.h`). That is the default, behind
`--//firmware/player_app:c3_vendor_l2` (True). This document maps every register
the C6's heapless MAC touches to its C3 counterpart, with evidence, so the
heapless MAC can run on the C3 too (`--//firmware/player_app:c3_vendor_l2=false`;
that image builds, but does not join yet).

The table lives in code in two places, kept in step:

- `firmware/netstack/src/soc.rs`: `soc::c6`, `soc::c3`, and `soc::active`
  (crate feature `esp32c3`, set for the C3 in `firmware/netstack/BUILD.bazel`).
  `regs.rs`, `lmac.rs` and `tx.rs` take their addresses from it.
- `firmware/player_app/soc_regs.h`: the C++ side (`netstack_transport.cpp`,
  `mesh_glue.h`, `clock_watch.h`).

## Method

1. Inventory. Every MMIO address in `firmware/netstack/src`,
   `player_app/netstack_transport.cpp`, `mesh_glue.h` and `clock_watch.h`.
2. Find the C6 vendor function that uses each one. The vendor libraries are the
   arduino-esp32 IDF 5.5 builds: `libpp.a`, `libnet80211.a`, `libphy.a` and
   `libcoexist.a` under `sdk/esp32c6/lib` and `sdk/esp32c3/lib`. They were
   disassembled with `riscv32-esp-elf-objdump -dr`. A small extractor resolves
   each function's `lui`+`addi`/load/store pairs to absolute addresses.
3. Read the same function in the C3 library. The two SoCs' Wi-Fi HALs share
   source, so most functions have the same name and the same control flow.
   Addresses that the C6 forms as `base - q*stride`, the C3 often forms as
   `(K - q) << 3`; `hal_mac_txq_enable` is an example.
4. Votes. A script aligns the per-function access sequences of all 240 common
   functions that touch MMIO and votes C6 address → C3 address. That found 220
   pairs. The vote only nominates a candidate. Every entry below that is marked
   **read** was checked by reading both disassemblies.

Tags: **read** = read in both disassemblies. **hdr** = from the SDK's
`soc/*_reg.h`. **infer** = from a neighbouring read register (same block and
shift), still to confirm. **open** = not yet resolved.

## Blocks

| Block | ESP32-C6 | ESP32-C3 | Evidence |
|---|---|---|---|
| Wi-Fi MAC (0x000-0xFFF) | 0x600A_4000 | 0x6003_3000 | every hal_mac_* accessor |
| Wi-Fi MAC (TX PHY words, key RAM) | 0x600A_5000 | 0x6003_4000 | mac_tx_set_plcp*, hal_crypto_set_key_entry |
| TSF / MAC timer | 0x600A_D000 | 0x6003_5000 | hal_now, hal_get_sta_tsf |
| PHY FE / PBUS | 0x600A_0000 | 0x6000_6000 (FE) | ram_pbus_force_mode; DR_REG_FE_BASE |
| PHY BB | 0x600A_7000 | 0x6001_C000 (BB/NRX) | phy_force_rx_gain_trig |
| Modem clock/reset | 0x600A_9800 (MODEM_SYSCON) | 0x6002_6000 (SYSCON) | phy_wifi_enable_set; hdr |
| RF analog I2C | 0x600A_F800 | open (ROM-resident on the C3) | ram_chip_i2c_readReg_org (C6 only) |

Per-register offsets do not carry over: within the MAC block the shifts are 0,
+4, −12, −0x94 and so on. Each register was mapped one at a time.

## MAC registers

| Use | C6 | C3 | Tag | Vendor function(s) (both SoCs) |
|---|---|---|---|---|
| Own MAC slot 0 lo | 0x600A_405C (+8n) | 0x6003_3040 (+8n) | read | hal_mac_set_addr |
| Own MAC slot 0 hi | 0x600A_4060, bit16 = valid | 0x6003_3044 (bytes only) | read | hal_mac_set_addr |
| Own MAC mask | none | 0x6003_3060 = ~0, 0x6003_3064 = 0xFFFF then bit16 = valid | read | hal_mac_set_addr (C3) |
| BSSID slot 0 lo / hi | 0x600A_4000 / 4004, bit31 = valid | 0x6003_3000 / 3004 | read | hal_mac_set_bssid |
| BSSID mask / valid | none | 0x6003_3020 = ~0, 0x6003_3024 = 0xFFFF, bit16 = valid | read | hal_mac_set_bssid, hal_mac_clr_bssid |
| RX control (bit31 = enable) | 0x600A_4080 | 0x6003_3084 | read | hal_mac_rx_enable/_disable, ic_set_vif |
| RX descriptor base | 0x600A_4084 | 0x6003_3088 | read | hal_mac_rx_set_base |
| RX descriptor next | 0x600A_4088 | 0x6003_308C | read | hal_mac_rx_read_rxdscrnext |
| RX descriptor last | 0x600A_408C | 0x6003_3090 | read | hal_mac_rx_read_rxdscrlast, hal_mac_rx_get_last_dscr |
| Interrupt enable | 0x600A_4C40 | 0x6003_3C34 | read | hal_init, hal_deinit, hal_sniffer_rx_set_promis |
| Interrupt status | 0x600A_4C48 | 0x6003_3C3C | read | hal_mac_interrupt_get_event |
| Interrupt clear | 0x600A_4C4C | 0x6003_3C40 | read | hal_mac_interrupt_clr_event, hal_init |
| Crypto ctrl 0/1/4 | 0x600A_4800/4804/4810 | 0x6003_3800/3804/3810 | read | hal_crypto_init/_enable/_disable |
| Crypto key-valid bits | 0x600A_4814 | 0x6003_3814 | read | hal_crypto_clr_key_entry, hal_crypto_is_key_valid |
| Key slot 0 (10 words, 40 B/slot) | 0x600A_5800 | 0x6003_4400 | read | hal_crypto_set_key_entry, _clr_key_entry (identical code) |
| TXQ PLCP0 / valid (bits 31:30) | 0x600A_4D6C − 0x10·q | 0x6003_3D08 − 8·q | read | hal_mac_txq_enable, hal_mac_set_txq_invalid, mac_tx_set_plcp0 |
| TXQ PTI/sequence word | 0x600A_4D68 − 0x10·q | 0x6003_3D04 − 8·q | read | hal_set_tx_pti, hal_mac_tx_config_edca |
| TXQ PPDU control (HE) | 0x600A_4D64 − 0x10·q | none | read | hal_mac_tx_set_ppdu (C6), hal_mac_tx_clr_mplen (C6 only) |
| PLCP0 address field | (desc − 0x4080_0000) & 0x7FFFF, \| 0x0060_0000 | desc & 0xFFFFF, \| 0x0020_0000 | read | mac_tx_set_plcp0 |
| TXQ PLCP1 (length) | 0x600A_5488 − 0x74·q | 0x6003_42F8 − 0x4C·q | read | mac_tx_set_plcp1 |
| TXQ PLCP2 / TXOP | 0x600A_54BC − 0x74·q | 0x6003_4314 − 0x4C·q | read | mac_tx_set_plcp2, mac_tx_set_txop_q, hal_attenna_init |
| TXQ PMD (result) | 0x600A_54E8 − 0x74·q | 0x6003_4320 − 0x4C·q | read | hal_mac_get_txq_pmd, hal_mac_tx_is_cbw40 |
| TXQ completion status | 0x600A_54E0 − 0x74·q | = PMD word | read | lmacProcessTxComplete: C6 calls hal_mac_get_txq_complete, the C3 calls hal_mac_get_txq_pmd |
| TXQ FTM t1/t4 | 0x600A_54F0/54F4 − 0x74·q | 0x6003_4338/433C − 0x4C·q | read | lmac_record_txtime |
| TX state 0/1 | 0x600A_4CB0 | 0x6003_3CA8 | read | hal_mac_get_txq_state |
| TX state 2 (done bitmap) | 0x600A_4CB8 | 0x6003_3CB0 | read | hal_mac_get_txq_state |
| TX state 0/1 clear | 0x600A_4CAC (write) | 0x6003_3CA4 (**read-modify-write** of bits 0-10 / 16-23) | read | hal_mac_clr_txq_state |
| TX state 2 clear | 0x600A_4CB4 | 0x6003_3CAC | read | hal_mac_clr_txq_state |
| MAC retention (init) | 0x600A_4CA8 | 0x6003_3CA0 | read | hal_mac_init, hal_mac_deinit, hal_pm_unblock_txq |
| TX conf 0-3 | 0x600A_40F8/40FC/4100/4104 | 0x6003_3100/3104/3108/310C | read | mac_txrx_init, hal_sniffer_rx_set_promis |
| TXQ enable (\|0x11) / conf 5 | 0x600A_4110 / 4114 | 0x6003_3114 / 3118 | read | mac_txrx_init (same values) |
| datapath 4C8C | 0x600A_4C8C | 0x6003_3C6C | read | mac_txrx_init, hal_init, hal_enable_extern_coex |
| datapath 4C98 (&~8) | 0x600A_4C98 | 0x6003_3C74 | read | mac_txrx_init |
| datapath 4C9C (\|3) | 0x600A_4C9C | 0x6003_3C78 | read | mac_txrx_init |
| datapath 4CA4 (&~0xF0\|0x40) | 0x600A_4CA4 | 0x6003_3C94 | read | mac_txrx_init |
| datapath 4C60 (\|0x7FFF_0000) | 0x600A_4C60 | 0x6003_3C54 | read | mac_txrx_init |
| datapath 4308 (\|2) | 0x600A_4308 | 0x6003_32B8 | read | mac_txrx_init, hal_deinit |
| HE timeouts 4C1C/4C20/4C24 | 0x600A_4C1C.. | 0x6003_3C10/3C14/3C18 | read (values differ) | mac_txrx_init. The C3 ORs 0xF0 into all three and the high bits into 3C10 itself. Replay the C3 sequence rather than translate. |
| TXQ power word | 0x600A_54AC − 0x74·q | open | open | hal_mac_tx_set_ppdu writes it on the C6; on the C3 that function only calls mac_tx_set_* (candidates: htsig at 0x6003_4300 / 4310) |
| TXQ words 548C/5490/54B0/54B4/54B8 | C6 template | open | open | the C6 template came from captures. On the C3, replay mac_tx_set_plcp1/_htsig/_duration (0x6003_42FC, 4300, 4310, 4318) |

`TX state 0/1 clear` differs in behaviour, not just address. `tx.rs` writes
`1 << queue` to the C6 register. The C3 code must reproduce
`hal_mac_clr_txq_state`'s read-modify-write.

## TSF, PHY, PBUS, RF

| Use | C6 | C3 | Tag | Vendor function(s) |
|---|---|---|---|---|
| MAC 1 MHz counter | 0x600A_D000 | 0x6003_5000 | read | hal_now, esp_wifi_internal_get_mac_clock_time, lmacAdjustTimestamp |
| TSF control / count | 0x600A_D014 / D020 | 0x6003_500C / 5018 | read | hal_get_sta_tsf, hal_get_tsf_time, tsf_hal_get_counter_value |
| PBUS force enable / latch | 0x600A_0904 / 090C | 0x6000_6104 / 610C | read | ram_pbus_force_mode |
| PBUS force gate (bit1) | 0x600A_981C | 0x6002_600C | read | phy_wifi_enable_set, ram_pbus_force_mode |
| PHY settle field | 0x600A_702C | 0x6001_C02C | read | phy_force_rx_gain_trig, phy_force_rx_gain |
| PBUS ctrl / data | 0x600A_08C8 / 08CC | 0x6000_60C8 / 60CC | infer | write_pbus_mem (C6); rom_write_gain_mem is in ROM on the C3 |
| PBUS readback | 0x600A_0914..0924 | 0x6000_6114..6124 | infer | ram_pbus_rd_addr (C6); rom_pbus_rd_addr in ROM on the C3 |
| RF I2C cmd / mask | 0x600A_F800 / F81C | open | open | ram_chip_i2c_readReg_org (C6); rom_chip_i2c_readReg in ROM on the C3 |

## SoC registers (not Wi-Fi private)

| Use | C6 | C3 | Tag |
|---|---|---|---|
| Wi-Fi MAC interrupt map | 0x6001_0000 (INTMTX) | 0x600C_2000 (INTERRUPT_CORE0_MAC_INTR_MAP) | hdr |
| SYSTIMER | 0x6000_A000 | 0x6002_3000 (same register layout) | hdr |
| Modem / Wi-Fi BB reset | 0x600A_9810 bit8 | 0x6002_6018 (SYSCON_WIFI_RST_EN): bit open | hdr / open |
| AES block | 0x6008_8000, clock/reset in PCR 0x6009_60C8, DS reset 0x6009_60E0 | 0x6003_A000, clock SYSTEM_PERIP_CLK_EN1 (0x600C_0014) bit1, reset SYSTEM_PERIP_RST_EN1 (0x600C_001C) bit1, no PCR | hdr |

The AES block is the one with no one-to-one C3 counterpart: the C3 has no PCR,
so clock and reset sit in the SYSTEM block. `ccmp.rs` selects HW AES on
`target_feature = "a"`. Since the C3 build moved to riscv32imc (commit
06e35526b), the C3 takes software AES, and the netstack self-test passes
(`enc=1 dec=1 ct=69c4e0d8`). A C3 HW-AES path is optional; it would use the
addresses above.

## Vendor functions the hijack calls

Each must exist on the C3 (in the library or in ROM) with a compatible
signature. All exist. The signatures are not yet checked:

| Function | C6 | C3 |
|---|---|---|
| wifi_hw_start / wifi_hw_stop | libpp | libpp |
| ic_set_vif | libpp | libpp |
| pm_go_to_wake / pm_go_to_sleep | libpp | libpp |
| ieee80211_ioctl (cmd 23) | libnet80211 | libnet80211 |
| wDev_Insert_KeyEntry | libpp | libpp |
| hal_crypto_enable | libpp | libpp |
| ic_set_rx_policy | libpp | libpp |
| esf_buf_alloc | libpp | ROM 0x4000_15BC |
| ppTxPkt | libpp | ROM 0x4000_1724 |
| ic_get_trc | ROM 0x4000_0C04 | ROM 0x4000_15D8 |

## Fixed on the way (they also broke the vendor path)

- mbedtls for the C3 was compiled against the C6 SDK headers. That gave it C6
  DMA ranges and AES/SHA addresses, and the AES DMA path recursed until the
  WPA2 join overflowed the `wifi` task stack. Fixed by
  `patches/embedded-mbedtls-c3-headers.patch`.
- C3 Rust was built for riscv32imac: the C6 toolchain won toolchain resolution.
  The FX VM trapped on `amoor.w`. Fixed by `//firmware/c3/rust` (riscv32imc,
  board-constrained) and `player_app/atomic_rmw.rs`.

## Next

1. Confirm the **infer** and **open** rows. Dump the ROM-resident C3 functions
   from the badge (`esptool dump-mem` on the 0x4000_xxxx jump-table targets of
   rom_pbus_rd_addr, rom_write_gain_mem, rom_chip_i2c_readReg) and read them
   the same way.
2. Replace the C6-captured TX template in `tx.rs` (`set_rate`, `set_rate_ex`)
   with a per-SoC template. For the C3, replay what mac_tx_set_plcp1 / _htsig /
   _duration / _txop_q / _pti write for a legacy-OFDM frame.
3. Per-SoC `lmac::datapath::txrx_init` sequence (the C3's mac_txrx_init writes,
   including 0x6003_30D8 / 30E8 / 30DC / 3C88, which have no C6 counterpart).
4. TX completion: on the C3, read the PMD word as the status and clear state
   with the RMW.
5. Bring-up on the badge with `--//firmware/player_app:c3_vendor_l2=false`:
   RX ring first (beacons), then TX of a probe request, then auth/assoc.
