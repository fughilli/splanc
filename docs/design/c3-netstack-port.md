# Porting the heapless MAC to the ESP32-C3

Status: the heapless MAC runs on the C3 and is the C3 default. The C3 player (the
LED badge) runs the netstack on its own MAC like the C6
(`--//firmware/player_app:c3_vendor_l2` = False, the default). The fallback, `=true`,
runs it over the vendor Wi-Fi driver's 802.3 seam (`firmware/player_app/vendor_l2.h`).
On the badge the heapless image scans, authenticates, associates, completes the
4-way handshake (software CCMP), gets a DHCP lease, and serves the agent over TLS.

The default was flipped after a soak test: one effect deploy, then 60 agent rounds
10 s apart. The heapless image completed 57 of 60 with no reboot; the 3 failures
were TLS handshakes over 8 s. The vendor-link image, on the same script, completed
51 of 60 and failed the deploy.

This document maps every register the C6's heapless MAC touches to its C3
counterpart, with evidence, plus the data-path formats that differ.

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
`soc/*_reg.h`. **rom** = read from the C3 mask ROM, dumped off the badge with
esptool (read-only; the functions the C3 library jumps to in ROM).
**captured** = read off a running badge (the vendor driver's own register and
descriptor values while it transmits). **measured** = observed on the badge with
our code. **infer** = from a neighbouring read register (same block and shift),
still to confirm. **open** = not yet resolved.

## Blocks

| Block | ESP32-C6 | ESP32-C3 | Evidence |
|---|---|---|---|
| Wi-Fi MAC (0x000-0xFFF) | 0x600A_4000 | 0x6003_3000 | every hal_mac_* accessor |
| Wi-Fi MAC (TX PHY words, key RAM) | 0x600A_5000 | 0x6003_4000 | mac_tx_set_plcp*, hal_crypto_set_key_entry |
| TSF / MAC timer | 0x600A_D000 | 0x6003_5000 | hal_now, hal_get_sta_tsf |
| PHY FE / PBUS | 0x600A_0000 | 0x6000_6000 (FE) | ram_pbus_force_mode; DR_REG_FE_BASE |
| PHY BB | 0x600A_7000 | 0x6001_C000 (BB/NRX) | phy_force_rx_gain_trig |
| Modem clock/reset | 0x600A_9800 (MODEM_SYSCON) | 0x6002_6000 (SYSCON) | phy_wifi_enable_set; hdr |
| RF analog I2C | 0x600A_F800 | 0x6000_E000 | ram_chip_i2c_readReg_org (C6); the C3 ROM's I2C routine at 0x4003_9170 |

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
| TXQ power word | 0x600A_54AC − 0x74·q | 0x6003_42FC − 0x4C·q, bits 16-23 (0x14 = full) | captured | the vendor's management frames carry 0x0014_4440, its data frames 0x0012_2220 |
| TXQ words 548C/5490/54B0/54B4/54B8 | C6 template | the 9-word block at 0x6003_42F8 − 0x4C·q | captured | see "TX template" below |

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
| PBUS ctrl / data | 0x600A_08C8 / 08CC | 0x6000_60C8 / 60CC | rom | write_pbus_mem (C6); rom_write_gain_mem (ROM 0x4003_BA64) |
| PBUS readback | 0x600A_0914..0924 | 0x6000_6118..6124; the (bank, sel) → (register, shift) table differs from the C6 (`regs.rs` `rd_addr` / `rd_shift`) | rom | ram_pbus_rd_addr (C6); rom_pbus_rd_addr (C3 ROM) |
| RF I2C cmd / mask | 0x600A_F800 / F81C | 0x6000_E000 / E01C | rom / infer | ram_chip_i2c_readReg_org (C6). C3 ROM 0x4003_9170: address `(0x1800_3800 + block) << 2`, busy bit 25, write = `host \| reg<<8 \| data<<16 \| 0x0500_0000`. The mask register is inferred from the C6 layout. |

## SoC registers (not Wi-Fi private)

| Use | C6 | C3 | Tag |
|---|---|---|---|
| Wi-Fi MAC interrupt map | 0x6001_0000 (INTMTX) | 0x600C_2000 (INTERRUPT_CORE0_MAC_INTR_MAP) | hdr |
| SYSTIMER | 0x6000_A000 | 0x6002_3000 (same register layout) | hdr |
| Modem / Wi-Fi BB reset | 0x600A_9810 bit8 | 0x6002_6018 (SYSCON_WIFI_RST_EN) bit0 (SYSTEM_WIFIBB_RST) | hdr |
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

## Data path formats (measured on the badge)

These are not register addresses, and they were the bring-up's real blockers:

| What | C6 | C3 | Tag | Where |
|---|---|---|---|---|
| RX buffer: RX vector before the 802.11 frame | 92 B | 48 B | measured (beacons start at offset 48) | `soc::*::RX_VECTOR_HDR` → `mac::RX_VECTOR_HDR` |
| DMA descriptor word0 | size[13:0], length[27:14] | size[11:0], length[23:12] (classic lldesc) | measured (a 14-bit split read a quarter of the length) | `soc::*::DESC_LEN_SHIFT` / `DESC_SIZE_MASK` (`mac.rs`, `tx.rs`) |
| TX descriptor length field | = size (+8 for a CCMP MIC) | = size + 4 (the FCS) | captured: the vendor's live descriptor `c005a056` (size 86, length 90, PLCP1 length 90) | `soc::*::TX_DESC_LEN_PAD` |
| TX buffer header before the frame | 8 B (byte0 = length) | none: the frame starts at offset 0 | captured | `soc::*::TX_HDR_LEN` |
| RX_DSCR_NEXT / _LAST readback | full CPU address | low 20 bits (`000a9a2c`) | measured | compare masked, if ever compared |
| PLCP0 | `desc − 0x4080_0000` \| 0x0060_0000 | `desc & 0xF_FFFF` \| 0x0020_0000 (the vendor sometimes also has bit 22 and bit 27) | read + captured | `soc::*::PLCP0_*` |

The TX descriptor length was the last blocker. With length = size, every frame
completed with PMD status 4, code 1. The C3's lmacProcessTxComplete jump table
(`lmac.o` `.rodata`, statuses 0-5: success, RTS error, CTS timeout, invalid, TX
error, ACK timeout) and lmacProcessTxError send code 1 to lmacProcessCollision.
So the MAC aborted the frame before it reached the air, and the AP never ACKed.

### TX template

Captured from the vendor's own frames, a legacy 6 Mb/s management frame on
queue q. `tx.rs` `c3_legacy_template`; `flen` = frame + FCS (+ MIC):

| Address (q = 0) | Value | Note |
|---|---|---|
| 0x6003_3D04 − 8q (PTI) | 0x4200_23FF | vendor 0x4200_23F5..FF |
| 0x6003_42F8 (PLCP1) | 0x0008_B000 \| flen | rate 0xB (6 Mb/s) in bits 12-15, bit 19. Vendor MCS7 data: 0x0209_F000 \| flen |
| +0x04 | 0x0014_4440 | power 0x14 in bits 16-23 |
| +0x08 | 0x8701_F707 | |
| +0x0C, +0x10 | 0 | |
| +0x14 | 0x0040_0000 | |
| +0x18 | 0x3040_0000 \| flen | 0x7040_0000 for the vendor's MCS frames |
| +0x1C | 0x0040_02E0 | |
| +0x20 | 0 | |

The C3 has this one template only: `set_rate_ex` ignores the rate on the C3, so
the P2P/mesh rate table (`p2p::tx_words`) is still C6-only. The join's
"1 Mb/s" management frames go out at 6 Mb/s, and the AP ACKs them.

## Fixed on the way (they also broke the vendor path)

- mbedtls for the C3 was compiled against the C6 SDK headers. That gave it C6
  DMA ranges and AES/SHA addresses, and the AES DMA path recursed until the
  WPA2 join overflowed the `wifi` task stack. Fixed by
  `patches/embedded-mbedtls-c3-headers.patch`.
- C3 Rust was built for riscv32imac: the C6 toolchain won toolchain resolution.
  The FX VM trapped on `amoor.w`. Fixed by `//firmware/c3/rust` (riscv32imc,
  board-constrained) and `player_app/atomic_rmw.rs`.

## BLE

Status: the BLE transport works on the C3, but BLE and the Wi-Fi radio don't fit in
the badge's RAM together. BLE is off by default (`LM_NO_BLE`; onboarding is the wired
console's `PROV`). `--//firmware/player_app:c3_ble=true` builds a BLE-only badge: the
controller comes up, and the radio stays off (`radio_bringup` holds it off below 40 KB
of free heap and logs `[wifi] radio held off`).

### Transport

The C6 drives its ROM controller through `r_ble_hci_trans_*`. The C3's btdm
controller (`libbtdm_app.a`, driven by `libbt.a`'s `bt.c`) has no such API. Its host
interface is VHCI, which passes whole H4 packets in both directions:

- Controller to host: the `notify_host_recv` callback, on the controller task. Events
  go through the same handler as on the C6. ACL packets go into the HCI ring the app
  loop drains.
- Host to controller: `esp_vhci_host_send_packet`, after
  `esp_vhci_host_check_send_available`. If the controller's queue is full, the loop
  waits up to 20 ticks.

The old C3 path declared `ble_hci_trans_*` and `os_mbuf_*` from `libbt.a`. Those
symbols belong to NimBLE's `esp_nimble_hci` glue, which needs NimBLE's npl and mbuf
pools (`nimble_port_init`). It linked, but it couldn't have worked.

### The init fault

The fault was not caused by mismatched headers. At boot, `initArduino` releases the
BLE controller's memory to the heap unless `bleInUse()` returns true. That function is
weak and returns true only when the Arduino BLE library is linked. On the C3 the
released memory includes the ROM controller's .data and .bss at 0x3FCDF09C (about
1.6 KB in all). `esp_bt_controller_init` then found heap contents where its ROM state
should be, and failed. Its error path deleted a garbage semaphore. Reproduced on the
badge: load access fault in `vQueueDelete` ← `semphr_delete_wrapper` ←
`btdm_controller_deinit_internal` ← `esp_bt_controller_init`.

The fix: `improv_ble_netstack.cpp` defines `bleInUse()` to return true on C3 BLE
builds. The C6 controller allocates its state at init, so the C6 keeps the default.

### Controller config

The controller allocates its exchange memory and environment from the heap at init. The
defaults (6 activities, two 100-entry scan-duplicate caches) asked for more than 35 KB:
the badge ran out partway through init, and the controller asserted in `emi.c`. The
C3 config is now: 2 activities (an advertising set and one link), no scanning, no
encryption, no BLE 5 features, no DTM or QA, no channel assessment, no LE ping. The
heapless host uses none of these. Without BLE 5, LE Set PHY fails and the link stays on
1M. Measured, init plus enable, from the heap:

| Config | Heap |
|---|---|
| defaults | > 35 KB (fails) |
| 2 activities, 10-entry duplicate caches | 29.6 KB |
| + no mesh duplicate filter, DTM, QA, channel assessment, ping | 29.2 KB |
| + no scan, no encryption | 29.0 KB |
| + no BLE 5 features (shipped) | 27.5-27.7 KB |

### RAM

Measured on the badge with the shipped config. The boot-step heap comes from the
`[heap] steps` line. The steady state comes from `[player-netstack]` lines with no
central connected.

| | BLE off (default) | `c3_ble`, BLE-only |
|---|---|---|
| Static (IRAM + .data/.bss) linked in by the controller | — | 24.6 KB (IRAM +20.0 KB of ROM patches such as `r_lld_*_hack`; .data/.bss +4.7 KB) |
| ROM controller region kept (not released) | — | ~1.6 KB |
| Heap before BLE init (boot step 14) | 64.1 KB | 38.2 KB |
| Controller init + enable | — | 27.7 KB |
| Radio bring-up (vendor esp_wifi init/start, scan, RX check; steps 16-17) | 32.4 KB | not run (held off) |
| Steady free / largest / min | 30.0 / 16.4 / 21.1 KB | 8.8 / 4.3 / 8.3 KB |
| Connected central (host player buffers + controller ACL) | — | about 7.9 KB more: free 0.8 KB |

So BLE costs about 54 KB of RAM: 24.6 KB static, 1.6 KB of kept ROM state and 27.7
KB of heap. A connected central needs about 8 KB more. The badge has 30 KB free. To run
BLE alongside the radio, about 25 KB has to be freed just to break even, and about
45 KB to keep today's 21 KB minimum-free margin.

A diagnostic image with the RX ring cut from 16 to 2 slots (−24 KB) and 6
management buffers still failed partway through esp_wifi init: it had 34.6 KB after
BLE, and the largest free block was 4 KB.

Even BLE-only, a connected central leaves under 1 KB free. On the shipped buffers
(1536 B frame, 3844 B RX, 2052 B TX), the player service runs out of memory on its
first request. With diagnostic buffers (512 B frame, 1028 B RX, 1028 B TX), the badge,
in offline mode, did the full round trip three times in a row from this Mac. Each
time it connected (MTU 247, DLE 251), discovered both services, read the Improv state
and capabilities, ran Improv identify (the badge blinks), and answered hello→welcome
(663 B in 96 ms) and get_status. Heap went back to 8.8 KB after each disconnect.
With `c3_ble`, an Improv Wi-Fi-settings RPC with a fake SSID got Provisioning, then
error 3 (unable to connect), then back to Authorized.

Ways to make room, none done here:

1. Move the controller's IRAM ROM patches to flash (IDF's `BT_CTRL_RUN_IN_FLASH_ONLY`,
   about 20 KB). The prebuilt `bt.c` registers its ISR as IRAM-safe, so it would also
   need a rebuilt `libbt.a` and a C3 `sections.ld`.
2. Shrink the static budget for the C3: the 16-slot RX ring (27.5 KB), the FX arena and
   decks (about 59 KB), and the TLS regions.
3. Time-share: BLE only until the first lease, then `esp_bt_controller_deinit` (gives
   back the 27.7 KB). The 24.6 KB of static RAM stays, which already leaves too little
   for TLS. So this needs (1) or (2) as well.

### Coexistence

On the C6, while a central is connected, `coex_timer_cb` (netstack_transport.cpp)
duty-cycles the MAC force-awake with `pm_go_to_sleep`/`pm_go_to_wake`. The C3 has both
functions in `libpp`, and the transport already runs the same tick on the C3. With BLE
on, the radio never starts, so this path is **untested on the C3**.

## Next

1. TX power: `soc::c3::TXQ_PWR_BASE` is still 0, so `ns_mac_set_tx_atten` does not
   reach the C3's power byte (block word +0x04, bits 16-23). The template always
   sends 0x14.
2. C3 rate templates for P2P/mesh (`p2p::tx_words`): capture the vendor's
   1/2/11 Mb/s and MCS words the same way.
3. `TxRing::service_completions` still does the C6's plain write to
   `TXQ_COMPLETE_CLR`. The C3 needs hal_mac_clr_txq_state's read-modify-write.
   The join and data paths poll `txq_completed`/`txq_result` and don't use it.
4. Per-SoC `lmac::datapath::txrx_init`. The player doesn't call it (the vendor's
   esp_wifi init has run by then); only the bare-metal examples do.
5. HW AES on the C3 (optional; software CCMP holds the link today).
