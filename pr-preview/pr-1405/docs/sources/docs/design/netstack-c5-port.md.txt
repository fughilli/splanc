# netstack on the ESP32-C5: port plan

Status: proposed, 2026-12-21. **M1 works on silicon** (#1319, stacked on the C5 build target
#1242). The C6's RX ring code, unchanged, received 205–903 beacons per 10 s run on all three rig-4
C5 units, 6 of 6 runs. Nothing past M1 is built yet.

Owner decision on desk D-929 (2026-12-21): *"We don't want the vendor wifi radio path in the
product. Their memory management is abysmal. We should start with porting netstack to C5."*

**Needs.** UN-7 (stable under memory pressure: the vendor Wi-Fi driver's buffers are the
heap-hungry part of the radio path), UN-6 (predictable performance on constrained hardware) and
UN-9 (lights stay smooth while the network works). The 5 GHz mesh backhaul
(`docs/design/mesh-5ghz.md`, #1242) is the reason for the C5. It measured 100 % delivery on
UNII-3 where 2.4 GHz is crowded, but it measured that on the vendor raw path. This plan puts it
on ours.

## 1. What "netstack" replaces today, and what it doesn't

On the C6 player (`//firmware/player_app:esp32c6_netstack`) the data path is ours. That covers
the RX descriptor ring, TX descriptors, MLME (auth/assoc), the WPA2 4-way and group rekey,
CCMP, DHCP, TCP, TLS and WebSocket, all heapless and sized at compile time
(`firmware/netstack/DESIGN.md`).

The vendor blobs still do a few jobs, all of them at bring-up and none of them per frame:

| Vendor job | Call site (`netstack_transport.cpp`) | Per-frame? |
| --- | --- | --- |
| PHY/RF init and calibration (libphy) | `esp_wifi_init`/`esp_wifi_start` in `radio_bringup` | no |
| Channel programming | `esp_wifi_set_channel` (join, background sweeps) | no |
| First AP scan cache | `wifi_scan_cache()` before the hijack | no |
| STA vif + force-awake | `ieee80211_ioctl` → `wifi_hw_start`, `ic_set_vif`, `pm_go_to_wake` | no |
| HW key slot (HW decrypt) | `wDev_Insert_KeyEntry` | at join |
| BLE controller + coex lever | `esp_bt_controller_*`, `pm_go_to_sleep/wake` (4 ms coex tick) | no |

The vendor buffer pools are cut to the minimum the driver accepts:
`static_rx_buf_num=2`, `dynamic_rx_buf_num=6`, `static_tx_buf_num=2`, AMPDU off, no NVS, and
the event loop is deleted after the scan. Its RX ISR is detached (`WIFI_MAC_INTR_MAP = 0`),
so no vendor buffer is touched per frame.

**The port keeps this boundary.** M1–M6 move the C6 architecture onto the C5 unchanged:
vendor PHY at bring-up, our data path. M7 (§5) covers how far the vendor can be pushed out
after that, with numbers. Writing our own PHY is not on the table for the C5. §2.6 has the
evidence.

## 2. C6 → C5 hardware deltas (evidence)

Method: both chips come from the same ESP-IDF build (v5.5.4 735507283d, esp32-arduino-libs
`43a8f6d`). That means the blob deltas are chip deltas and not version noise. Sources:

- the SoC headers (`soc/reg_base.h`, `soc_caps.h`, `soc.h`, `interrupt_matrix_reg.h`,
  `pcr_reg.h`, `modem/reg_base.h`);
- the ROM linker scripts (`esp32c{6,5}.rom.*.ld`);
- `libpp.a`/`libnet80211.a`/`libphy.a`, compared per function on the MMIO addresses each one
  uses.

The comparison tool, `tools/blobdiff/mmio_by_function.py` (this PR), lifts
`lui`+`addi`/`lw`/`sw` pairs out of `objdump -d` and diffs the address sets per function.
Across the `hal_`/`mac_`/`wDev_`/`ic_`/`pm_`/`tsf` functions of `libpp.a` it found 102 with
identical register sets and 154 that differ. The rows below are the ones netstack touches.
To reproduce one row: `mmio_by_function.py --objdump riscv32-esp-elf-objdump
<c6>/lib/libpp.a <c5>/lib/libpp.a --addr 0x600a4084`.

### 2.1 Core, memory, interrupts

| | ESP32-C6 | ESP32-C5 | Evidence | Impact |
| --- | --- | --- | --- | --- |
| ISA | rv32imac | rv32imac | SDK `flags/c_flags`: `-march=rv32imac_zicsr_zifencei` on both | Same Rust target. **`target_feature="a"` no longer tells the chips apart** (§2.5) |
| HP SRAM | 512 KB, 0x4080_0000–0x4088_0000 | 384 KB, 0x4080_0000–0x4086_0000 | `soc.h` `SOC_DRAM_HIGH` | **−128 KB** (risk R1) |
| App-usable SRAM | 0x6E610 = 441.5 KB | 0x4E5A0 = 313.4 KB | `ld/memory.ld` `sram_seg` | The boot-heap budget has to be re-proved |
| SRAM base for TX PLCP0 encoding | 0x4080_0000 | 0x4080_0000 | `SOC_DIRAM_DRAM_LOW` | `tx.rs` `SRAM_BASE` unchanged |
| Interrupt controller | PLIC | CLIC | `soc_caps.h` `SOC_INT_PLIC_SUPPORTED` / `SOC_INT_CLIC_SUPPORTED` | Map register is the same, see next row |
| WiFi MAC interrupt map | `0x6001_0000` (source 0) | `0x6001_0000` (source 0) | `interrupt_matrix_reg.h`; `interrupts.h` `ETS_WIFI_MAC_INTR_SOURCE = 0` | Writing 0 still detaches it: `ETS_INVALID_INUM = 0` on the C5 (`soc.h:230`). Checked on silicon in M1 |

### 2.2 WiFi MAC (`0x600A_4000` block)

The C5's MAC is version 3 (`SOC_WIFI_MAC_VERSION_NUM` 2 → 3). The register block base is the
same, and the RX side is unchanged:

| Register (netstack name) | C6 | C5 | Evidence (C5 `libpp` users) |
| --- | --- | --- | --- |
| `RX_CTRL` (enable bit31, reload bit0) | 0x600A_4080 | same | `hal_mac_rx_enable`, `hal_mac_rx_set_dscr_reload` (byte-identical code) |
| `RX_DSCR_BASE/NEXT/LAST` | 0x600A_4084/88/8C | same | `hal_mac_rx_set_base`, `hal_mac_rx_read_rxdscrnext`, `hal_mac_rx_get_last_dscr` |
| `INT_STATUS/INT_CLEAR` | 0x600A_4C48/4C | same | `hal_mac_interrupt_get_event/clr_event` |
| Own MAC slot 0 (auto-ACK) | 0x600A_405C/60 | same | `hal_mac_set_addr` |
| BSSID slot 0 | 0x600A_4000/04 | same | `hal_mac_set_bssid` |
| MAC retention (`hal_mac_init`) | 0x600A_4CA8 | same | `hal_mac_init` (byte-identical) |
| Crypto engine ctrl, key slots | 0x600A_4800/04/10/14, 0x600A_5800+40·n | same | `hal_crypto_init/enable`, `hal_crypto_clr_key_entry` |
| TXQ PLCP0 (`desc − SRAM_BASE \| 0xC000_0000`) | 0x600A_4D6C − 0x10·q | same | `hal_mac_txq_enable`, `hal_mac_set_txq_invalid` |
| TXQ state / clear | 0x600A_4CB0 / 4CAC | same | `hal_mac_get_txq_state`, `hal_mac_clr_txq_state` |
| Hung-queue recovery (`tx::txq_unstick`, #1590): CCA override, timeout state/clear | 0x600A_4C5C, 4CB0 / 4CAC bit 16+q | same | `hal_mac_tx_set_cca`, `hal_mac_clr_txq_state`, `hal_mac_set_txq_invalid`, `hal_mac_txq_disable`, `lmacProcessTxTimeout` are instruction-identical; `lmacDisableTransmit` differs only in a struct stride. Not yet exercised on C5 silicon |
| **`mac_txrx_init` sequence** (`lmac.rs` `SEQ`, 16 entries) | as reversed | the 0x40F8..0x4114 words (6 of 16) sit **one register higher**, 0x40FC..0x4118; the rest is unchanged | full diff of C5 vs C6 `mac_txrx_init`: only those `addi` offsets differ (+4). An earlier set-based diff read this as 0x40F8 → 0x4108; corrected in M2, and on silicon the moved words hold `mac_txrx_init`'s values |
| **Per-queue TX PHY block** (rate, PLCP1/2, length) | base ≈0x600A_5488, stride 0x74 | **re-laid out, stride 0x78**: one word inserted at 0x54BC (HE HT-control, `hal_he_set_htc`); PLCP1/W2/W3 +0x28 (0x5488 → 0x54B0), PWR and everything after +0x2C (PWR 0x54D8, PLCP2 0x54E8, status 0x550C, PMD 0x5514, FTM 0x551C). Bit layouts identical. M2: the vendor's own probe-request words read back at these addresses | `mac_tx_set_plcp2`: 0x54BC → 0x54E8, stride `li -116` → `li -120`; `dbg_read_tx_sig`: 0x5488 → 0x54B0, 0x54A0 → 0x54CC, 0x54A4 → 0x54D0; `hal_mac_get_txq_complete`: 0x54D0/54E0/54F4 → 0x54FC/550C/5520 |
| **TSF timer** | 0x600A_D000 block (`D014` latch, `D020` count) | **0x600A_D800** block (`D814`, `D820`) | `hal_mac_tsf_get_time`, `tsf_hal_get_counter_value` and every other TSF accessor (69 functions): +0x800, some fields +0x808 |
| RX vector header before the frame | 92 B (`RX_VECTOR_HDR`, measured on C6) | **64 B, measured** (M1: every beacon, 6 runs) | `sizeof(esp_wifi_rxctrl_t)` built under `CONFIG_SOC_WIFI_MAC_VERSION_NUM` 2 → 0x5C, 3 → 0x40 (same header file, two layouts). On silicon, byte 0 RSSI matches the vendor's within 1–2 dB |
| **Frame length** | descriptor length | **from the RX vector**: `sig_len` (@56) − 4 | M1: the MAC strips the FCS and doesn't DMA it. The descriptor length is `roundup4(sig_len − 4)` (282/282). Every good beacon's IEs tile exactly to `sig_len − 4`. `mac.rs` `reap` has to take the length from the vector on the C5 |
| Descriptor pointer readback | address | **SRAM offset** (`BASE` reads 0x0081F764 for 0x4081F764) | M1 register dump. Writes take full addresses, as on the C6 |
| Modem syscon | 0x600A_9800 | 0x600A_9C00 | `modem/reg_base.h` | Not used by netstack today |

**Conclusion for the MAC.** RX ports with two changes: the vector size and the frame length.
M1 runs the C6's `RxRing` and `lmac::datapath` code byte for byte. **The hand-over doesn't
always take on the first install.** In 10 boots the first install moved `RX_DSCR_NEXT` into our
ring 5 times, and the second install always did. M1 verifies it and retries (bounded). The C6
player installs twice anyway. **M2 root-caused it:** the reload loads the base latched at the previous *arm*, so the C6 order (stop, BASE, reload, arm) re-loads the old ring (took at once 2–4/30 per unit). Arming first and then reloading (repeated 300 µs apart, because a reload during a frame is dropped) took 30/30 on all three units: `RxRing::install_verified` (#1325). TX needs work. The PLCP0 arm is unchanged, but the per-queue rate and
length words that `tx.rs` `set_rate` writes (0x5488…0x54BC, stride 0x74) have moved and been
re-laid out. Two of the `mac_txrx_init` words have also moved. That is M2.

### 2.3 Vendor entry points the transport calls

All of them exist on the C5 with the same names. Some moved from flash into mask ROM, where
they can't be patched or relinked:

| Symbol | C6 | C5 |
| --- | --- | --- |
| `wifi_hw_start/stop`, `ieee80211_ioctl` | libnet80211 | libnet80211 |
| `ic_set_vif`, `pm_disconnected_stop`, `pm_go_to_wake/sleep`, `ic_set_rx_policy`, `ic_rx_enable_bssid_check`, `wDev_Insert_KeyEntry`, `hal_crypto_enable` | libpp | libpp |
| `ic_get_trc` | ROM 0x40000c04 | ROM 0x40000c74 |
| `ppTxPkt`, `esf_buf_alloc`, `wDev_AppendRxBlocks` | libpp | **ROM** (0x40000ea8, 0x40000bf4, 0x40000fb0) |
| ROM symbol counts: pp / net80211 / coexist / phy | 353 / 37 / 23 / **224** | 400 / 60 / 24 / **6** |

The vendor TX control block layout changed too: `mac_tx_set_plcp1/2/htsig` read the
descriptor's PHY info at +56 on the C5, against +52 on the C6. The HW-encrypt `ppTxPkt` bridge
(`hw-crypto-tx-seam.md`, not used in production; software CCMP is) would have to be reverse
engineered again. Nothing on the production path depends on it.

The `ioctl` command number (23, `sta_rx_start_handler`) and the `ic_set_vif` arguments are
reversed C6 ABI. They are re-checked at M3, the first milestone that needs the STA vif.

### 2.4 BLE and coexistence

- **HCI ABI: same as the C6.** `r_ble_hci_trans_cfg_hs/hs_cmd_tx/hs_acl_tx/buf_alloc` are in
  `libble_app.a` on both chips, so `hci.rs` and the player's Improv path need no shim. This
  is unlike the C3 port (#216), where the names had no `r_` prefix.
- **Coex.** `SOC_COEX_HW_PTI` is on both chips, and the PM lever (`pm_go_to_sleep/wake`) the
  4 ms coex tick uses exists on the C5. The C5 has **one RF chain for both bands**. #1242
  measured a 0.9 ms switch within a band and 1.3 ms across bands. So 5 GHz Wi-Fi and 2.4 GHz
  BLE still time-share one radio, and the phase-aware BLE yield has to be re-measured on the
  C5 (M5).

### 2.5 Crypto (HW AES for CCMP)

The AES block is at the same base with the same register offsets (`aes_reg.h`, 0x6008_8000).
**The PCR clock/reset words moved**: `PCR_AES_CONF` 0xC8 → 0xCC and `PCR_DS_CONF` 0xE0 → 0xE4
(`pcr_reg.h`). On the C6, 0xCC is the SHA clock.

`ccmp.rs` `hw_aes` is selected by `target_feature = "a"`, which is true on the C5 too. It
already **compiles for the C5 with the C6's PCR offsets**. `//firmware/c5mesh` links the crate
but never calls CCMP, so nothing breaks today. Before M3 the chip has to be an explicit cfg
(see §4), not an ISA feature. **Done in M3 (#1327)**: `--cfg esp32c5` selects 0xCC/0xE4, and
the FIPS-197 self-test passes on the C5's hardware block.

One more crypto register matters for a software-CCMP station: `CRYPTO_CTRL0` (0x600A_4800,
the same address on both chips, `hal_crypto_init`). The vendor leaves it on (0x0003_0000). With
it on and no key installed, the C5 MAC never puts protected unicast to us into the ring:
broadcast under the group key still arrives, so DHCP works, but ARP and ping replies don't. The
C6 transport clears it after the 4-way handshake for the same reason. M3 clears it at the
hijack.

### 2.6 PHY: stays vendor

The C5's libphy is a different generation:

- The C6 has 224 PHY routines in mask ROM. The C5 has 6 (`set_chan_reg`,
  `set_channel_rfpll_freq`, `chip_v7_set_chan_ana`, …), so the rest of the C5 PHY is in
  `libphy.a`, in flash and RAM.
- The PBUS force-mode registers `regs::pbus` names (0x600A_08C8/08CC/0904/090C) are not used
  by any C5 libphy function.
- `chip_v7_set_chan` and `ram_pbus_force_mode` don't exist on the C5.

`regs::pbus`, `regs::i2c_rf` and `phy.rs` were C6 reverse-engineering stubs and are not on the
product path. They don't port, and nothing here asks them to.

### 2.7 5 GHz

- `SOC_WIFI_SUPPORT_5G`. Channels are set with `esp_wifi_set_channel` after
  `esp_wifi_set_band_mode`. Regulatory comes from `esp_wifi_set_country_code`.
- **No DSSS/CCK on 5 GHz.** `tx.rs` writes a fixed rate word (`0x1414_0014`) captured on the
  C6 at 2.4 GHz. M5 has to program an OFDM rate for 5 GHz frames. #1242 found that the vendor
  rejects 11a/HT/HE rates while tuned to 2.4 GHz; the reverse also needs checking.
- The join scan hop list (`wifi_scan.h`) is 2.4 GHz only.
- DFS channels (52–144) are passive-scan only. A STA may follow an AP there, but the mesh
  backhaul stays on non-DFS UNII-1 (36–48) and UNII-3 (149–165), as in `mesh-5ghz.md`. On the
  bench, UNII-1 delivered 3–93 % (neighbour interference) and UNII-3 delivered 100 % (#1242).

## 3. Code structure

- **Chip cfg, not ISA cfg.** The netstack crate gets a `--cfg esp32c5` from a
  `select(@embedded//platforms:is_esp32c5)` in `rustc_flags`. `regs.rs` grows a `chip`
  module with the per-chip constants from §2.2 and §2.5:
  - `mac_txrx_init` words;
  - the TX PHY block base and stride;
  - TSF base;
  - `RX_VECTOR_HDR`;
  - `PCR_AES_CONF`/`PCR_DS_CONF`.

  Nothing chip-specific stays hard-coded in `tx.rs`, `lmac.rs`, `mac.rs` or `ccmp.rs`. Host
  tests run the register-sequence checks for both chips.
- **The transport.** `netstack_transport.cpp` has one `LM_CHIP_ESP32C3` guard today. The C5
  gets no guard: it takes the same path, with the chip constants supplied from Rust.
- **The player build.** The in-tree C5 target is IDF-only (#1242), but arduino-esp32 3.3.10
  (the core already in the nix store) ships an `esp32c5` variant. M4 wires the Arduino core
  for the C5 in `patches/embedded-esp32c5.patch`, the way the C6 is wired, so `main.cpp` and
  the transport build unchanged.

## 4. Milestones

Each milestone ends with a HITL test on a rig-4 C5 unit (`sku=esp32c5`, units `c5-f930d0`,
`c5-f92f80`, `c5-f9317c`) that asserts on the DUT's serial log. The log is attached to the
result. M1–M4 are on 2.4 GHz against the rig's own AP; M5–M6 add 5 GHz. M5 is radio-only
and runs before M4: M4 waits for the RAM refactor (§5a, D-940).

| M | Scope | What the HITL test proves | Depends on |
| --- | --- | --- | --- |
| **M1** RX sniff, 2.4 GHz | C5 build of the unchanged `RxRing` + `lmac::datapath`; vendor PHY; ISR detach on CLIC | `netstack_c5_rx_sniff`: (a) `RX_DSCR_NEXT` moves into our ring; (b) ≥10 beacons land in it; (c) one stable RX-vector offset, and it is 64 B; (d) ≥90 % of good beacons (rx_state 0) arrive whole, with their IEs tiling exactly to the MPDU end (the MAC strips the FCS, so it can't be checked); (e) the BSSIDs match a vendor promiscuous reference on the same channel; (f) the vendor sees zero frames after the hijack. **Done: 6/6 PASS (#1319)** | #1242 |
| **M2** TX + ACK | Re-derive the C5 TX PHY block: per-field diff of `mac_tx_set_*` plus a vendor-TX register capture, as the C6's M1a did. Per-chip `mac_txrx_init`. Own-MAC auto-ACK | `netstack_c5_txrx`: probe requests from our TX ring get probe responses addressed to our MAC; frames to a non-existent station end in ACK timeout 20/20 (so the completion status is real); the RX hand-over fix takes 30/30. The AP ACK rate is measured, not gated (rig-4's C5s have a weak 2.4 GHz path: best AP -62 to -78 dBm, a second C5 a metre away at -101 dBm). **Done: 3/3 PASS (#1325)**: AP ACKed 18/20 at -62 dBm (1 Mb/s 10/10), 5–7/20 at -70 to -78 dBm | M1 |
| **M3** Association + WPA2 | Chip cfg (§3), PCR offsets for HW AES, ioctl/STA vif path, the transport on the C5 (still in a test app) | Auth, assoc, then the 4-way to DONE on the rig AP. A group rekey is serviced (`rekeys=` counter). CCMP round trip (ping). HW AES self-test passes on the C5. **Done: 4/4 PASS (#1327)** on all three units. Auth and assoc took the first try. Join took 82–578 ms. DHCP ran under the group key, and 4–5/5 pings ran under the pairwise key. The vendor's STA-mode start gives own-MAC auto-ACK, with no ioctl needed. A group rekey was **not** seen: the rig AP doesn't rekey within a 40 s run. That path is software, the same as on the C6. ACK rate against signal: see "M3 results" below | M2 |
| **M4** DHCP, TCP, TLS: the player | Arduino core wiring for the C5; one `player_app` image for both chips (D-940: full parity); boot-heap budget gate for the C5 (`boot_heap_budget_test` calibration). See "M4 plan" in §5a | `e2e_netstack` and `loaded_tls` with `sku=esp32c5`, on 2.4 GHz and on the M5 5 GHz AP: BLE Improv provisioning, DHCP, wss :443, a session. Boot heap ≥ 151,864 B for 1024+1024 LEDs, measured | M3, M5, the RAM refactor's cuts (docs/design/ram-refactor.md) |
| **M5** 5 GHz | Band mode, 5 GHz channel list (UNII-1/3 active, DFS passive), OFDM rates for 5 GHz TX, country code, coex re-measure | Join a 5 GHz AP: the M3 checks (WPA2, DHCP, ARP, pings, the ACK study at 6–54 Mb/s with the AP's own receive counts) plus a serviced group rekey. `e2e_netstack` over it moves to M4, which brings the player. The AP is a **second C5 unit running a vendor softAP** (a DUT, so this needs no rig-host change; their 5 GHz link was fine in #1242, but at 2.4 GHz they hear each other at -101 dBm, M2). A real 5 GHz rig AP is a host change and goes to the owner. **Done: 2/2 PASS (#1346)**, stations f9317c and f930d0 against the AP c5-f92f80 on channel 36. Join took 64–66 ms. 5/5 pings. The rekey was serviced on the first try, and 5 group frames decrypted under the new GTK. See "M5 results" below | M3 |
| **M6** Mesh on 5 GHz | Netstack raw p2p frames (`p2p.rs`) on the C5 backhaul in place of `c5raw`'s `esp_wifi_80211_tx` | Re-run the #1242 suite on our TX/RX path. Delivery, RTT (vendor 0.47 ms at 24M) and clock-offset SD (vendor 0.7–3 µs) no worse than the vendor numbers. Then `mesh_*` HITL on C5 units | M2, M5 |
| **M7** (owner decision) Less vendor | Measured RAM of what is left (§5) | Heap delta per option | M4 |

M1 is tractable now and is in its own PR. M2 is the first milestone with real reverse
engineering in it (the TX block). M4 is the first one a user would see.

### M3 results: ACK rate against signal

The M3 probe sends blocks of 40 encrypted frames to the AP, one attempt each, with no MAC
retry. Each block uses one TX rate, one gap and one power. Before and after each block, the
harness reads the AP's own counters for our station. The counters give the signal of our
frames at the AP and how many frames the AP received. Results are at full power, on rig-4's
AP (channel 1, 5 dBm):

| Unit | AP at the C5 | C5 at the AP | 1/2/11 Mb/s (5 blocks) | 6 Mb/s | 24 Mb/s |
| --- | --- | --- | --- | --- | --- |
| c5-f9317c | -69 dBm | -59 dBm | 166/200 (83 %) | 29/40 (AP got 31) | 25/40 (AP got 32) |
| c5-f930d0 | -85 dBm | -70 to -78 dBm | 138/200 and 151/200 (two runs) | 28–33/40 | 19/40 |
| c5-f92f80 | -92 dBm | -73 to -80 dBm | 132/200 (66 %) | 30/40 | 2/40 |

Lower TX power at 1 Mb/s moved the C5's signal at the AP down. f92f80 got 21/40 at -83 dBm,
9/40 at -84 dBm and 0/40 at the lowest power byte. f930d0 got 24–25/40 at -82 to -86 dBm and
3/40 at the lowest power byte.

What the numbers say:

- **At DSSS rates, every frame we saw no ACK for is a frame the AP never received.** The AP's
  receive count equals our ACK count in all 15 DSSS blocks. At OFDM rates, the AP received 1–7
  more frames than we saw ACKs for. So a small share of ACKs is lost on our side, where the
  C5's receive path is weak.
- **About 17 % of frames are lost even on a strong uplink, and the weak link is not the
  cause.** At -59 dBm at the AP, 17 % of single attempts are still lost. The share is about the
  same at 1, 2 and 11 Mb/s and with 2, 15 or 50 ms between frames. Lost frames go out on time:
  arm to done is the frame's airtime plus the ACK timeout (1166 µs at 1 Mb/s), the same as for
  ACKed frames. So the loss is not a TX timing problem either. The likely cause is the shared
  channel 1 (rig-1's AP is also on channel 1, plus the house). A C5 that hears other stations
  only at about -96 dBm also defers to few of them, so hidden-node collisions are likely too.
- **The weak link adds loss only near the bottom.** 24 Mb/s fails at -80 dBm at the AP (2/40),
  and 1 Mb/s falls off below about -83 dBm.
- **For the product**, MAC retries hide the floor: every join frame went through within its 8
  attempts. The open question for M4 is throughput under that loss. A C6 on the same AP with
  the same single-attempt probe would show whether the floor is the channel or the C5. That is
  a cheap follow-up, and it would reuse the probe (`//firmware/netstack:c6_sta_probe`, #1327).
- **Same-AP C6 control (done): the floor is mostly the channel.** c6-877188 ran the same
  probe on the same AP. At -38 dBm at the AP (21 dB above f9317c), it still lost 9 % at
  DSSS: 182/200, flat across rate and gap, and the AP's rx count equals the ACK count. OFDM
  was worse: 6 Mb/s 28/40, and 24 Mb/s 9/40 at -40 dBm, which is no link-budget problem. On a
  clean 5 GHz channel the C5 loses nothing at 6 Mb/s (M5 results). The C5's extra ~8 points
  at DSSS fit its smaller margin.

### M5 results: 5 GHz, channel 36

The AP is a second rig-4 C5 running `c5_softap`, a vendor WPA2 AP and a test peer only.
It counts our datagrams per block, so "AP rx" below is what its own stack received. Each
block is 40 frames, one attempt each, at full power unless marked.

| Block | f9317c (AP -68 dBm at us, us -76 at AP) | f930d0 (AP -59, us -70) |
| --- | --- | --- |
| 6 Mb/s, 15/2/50 ms gap | 40/40, 40/40, 40/40 (AP rx the same) | 40/40, 40/40, 40/40 |
| 12 / 24 / 54 Mb/s | 38 / 39 / 35 | 40 / 40 / 28 |
| 6 Mb/s at power 0x0C / 0x06 / 0x00 | 35 / 36 / 36 | 40 / 37 / 37 |

- **The ~17 % floor of 2.4 GHz is gone on channel 36.** The same unit f9317c sends 6 Mb/s
  at 120/120 here, against about 83 % at 1 Mb/s on channel 1. That fits a busy channel 1,
  not the C5's TX path. (The same-AP C6 control on channel 1 is the direct test of that.)
- The AP's receive count equals our ACK count to within one frame in every block. So on
  5 GHz, too, the frames we lose are frames the AP never got.
- 54 Mb/s loses 12–30 % at these levels. MAC retries and rate control cover that.
- About 1 frame in 1,000 from the AP has an RSSI byte that is not a signal level (24, 56,
  89, -121). r8's was a beacon with rate code 13. These frames are logged as `RSSI_ODD` and
  kept out of the stats. The vector format for them is open (M6).

## 5a. RAM fit for the C5 player (tracked for the RAM refactor)

**Decision (D-940, owner, 2026-12-21): full parity.** One player app for both chips at
1024+1024 LEDs, reached by a RAM refactor on both chips (docs/design/ram-refactor.md, run
by its own program). This section is the C5's number for that program to track the gap
against. It is kept current as the netstack-side numbers change.

**Gap tracker** (C5, 1024+1024 LEDs, the current C6 player unchanged):

| Date | C5 boot heap | Needed | Gap | Basis |
| --- | ---: | ---: | ---: | --- |
| 2026-12-21 | ≈ 15,600 | 151,864 | **≈ 136,300** | arithmetic below (±10 KB); replaced by a measured number at M4's first link |

A link-only build of the player for the C5 needs the Arduino core wired for the C5, which is
M4 work. So this estimate is arithmetic from measured pieces, accurate to about ±10 KB:

| Term | Bytes | Source |
| --- | ---: | --- |
| C6 player boot heap (free before the LED buffers) | 152,416 | `boot_heap_budget.json` calibration (#1108 image, HITL rig-4) |
| − SRAM the C5 lacks (`sram_seg` 0x6E610 − 0x4E5A0) | −131,184 | both SDKs' `ld/memory.ld` |
| ± ROM/bootloader region above `sram_seg` (C6 72,176, C5 72,288) | +112 | same |
| − vendor static growth on the C5 | ≈ −5,700 | `.iram*`/`.data`/`.bss` archive totals of the wireless libraries: libphy +6,754, libnet80211 +3,251, libpp +687, libble_app −5,147, others ±0.3 K |
| **C5 boot heap, same app** | **≈ 15,600** | |
| Needed for 1024+1024 LEDs | 151,864 | 63,800 LED buffers + 63,488 `kRuntimeHeapReserve` + 24,576 `kHeapFloor` |
| Needed for 0 LEDs | 88,064 | reserve + floor |

**Verdict: the C6 player as it is does not fit on a C5 at any LED count.** It is about 72 KB short
of booting with no LEDs at all, and about 136 KB short of 1024+1024. A lower LED cap alone
does not fix it. Every 1,024 LEDs costs about 31.9 KB (63,800 B per 2,048), so even a
256-LED cap needs about 80 KB cut from the static footprint first.

Where 136 KB could come from (C6 `reference` symbols, all bytes):
- RAM arenas sized for the C6, each a parameter: the netstack RX ring 27,524 (16 × 1,700 B
  slots), `FX_ARENA` 24,576, `g_slot_mem` 13,824, `ARENA_MEM` 12,288, `DECK_A` and `FX_AUX`
  11,676 each, `g_small_mem` 10,240, the log ring 8,544.
- 101 KB of IRAM code, some of which could run from flash on the C5.
- The runtime reserve. `kRuntimeHeapReserve` was re-measured at 61.5–61.9 KB of real use,
  mostly the TLS session.

The owner chose the cuts (D-940): a refactor that fits both chips, not a lower cap. M4's link
build replaces the estimate with a measured number, and the C5 calibration of
`boot_heap_budget_test` gates it from then on.

Netstack-side terms the refactor can count on (measured in M1–M5):
- The RX ring is chip-independent: 16 slots of 1,700 B on both (27,524 B with the ring
  header). The C5's RX vector is 28 B smaller (64 vs 92 B), which does not change the slot.
- The C5 needs no CCMP software fallback: the HW AES block is the same (§2.5), so no extra
  table RAM.
- The vendor's static growth on the C5 (≈ 5.7 KB, above) is in libphy/libnet80211, which the
  netstack keeps (PHY, channel, scan). It is not reclaimable from our side before M7.

### M4 plan (after the refactor's cuts land)

1. **Arduino core for the C5.** The core is wired for the C6 only. Add the C5 variant the
   way #1242 added the IDF-only target, then a link-only `player_app` build for the C5.
2. **Measure.** The link build's boot heap replaces the ≈ 15.6 KB estimate in the gap
   tracker above. The C5 calibration of `boot_heap_budget_test` goes in from then on, so
   each refactor PR shows its C5 effect.
3. **Transport.** The player's netstack transport takes the per-chip constants already
   proven in M1–M3 (RX vector, TX block map, PCR offsets, CRYPTO_CTRL0) and M5's band and
   OFDM-rate selection.
   Two places still assume the C6 and are not built for the C5 today: the stamp settle
   (`ftm::settle_stamps`, #1419/#1551) reads bytes 76–80 of a 92 B RX vector, which on the
   C5 are frame bytes, and `netstack_transport.cpp`'s TX dumps read `0x600A_54E0..54F4`.
4. **HITL.** `e2e_netstack` and `loaded_tls` with `sku=esp32c5`, on the rig AP (2.4 GHz)
   and on the M5 test AP (5 GHz). BLE Improv, DHCP, wss :443, a session.
5. **Gate.** M4 lands when the C5 boots with ≥ 151,864 B of heap at 1024+1024 LEDs.
   Until then the link build and the measured gap are useful on their own, so step 1–2 can
   land before the refactor finishes.

## 5. Pushing the vendor out further (M7, for later)

Once M4 runs, the remaining vendor footprint can be measured instead of guessed. M1 measured
the heap cost of `esp_wifi_init` with the player's minimal config on the C5: **32,796 B**
(221,624 → 188,828 B free). Options, cheapest first:

1. **Keep as is.** Vendor at bring-up only, nothing per frame (the C6 today).
2. **Drop `esp_wifi_*`, keep `esp_phy_enable` and the PHY channel calls.** No net80211/pp
   state or buffers are allocated at all. This needs the STA-vif and force-awake effects of
   `wifi_hw_start`/`ic_set_vif`/`pm_*` reproduced in our own register writes. Most of those
   registers are already identified in §2.2.
3. **Own PHY.** Not tractable on the C5 (§2.6). Not proposed.

## 6. Risks

| # | Risk | Mitigation / when it's known |
| --- | --- | --- |
| R1 | **128 KB less SRAM** (313 vs 441 KB usable). The C6 player needs 151,864 B of boot heap for 1024+1024 LEDs. §5a estimates about 15.6 KB of boot heap on a C5 for the same app, which does not even boot | Cut static RAM about 136 KB (§5a lists candidates) before M4. M4 measures it. The boot-heap gate gets a C5 calibration. The C5 SKU may ship a lower `max_leds`. That is a product call and would come to the owner with numbers |
| R2 | TX PHY block re-layout: a wrong rate word transmits silently at the wrong rate, or not at all | M2 derives it field by field from the blob and checks it over the air (probe responses, AP retry counters) |
| R3 | Vendor functions now in ROM (`ppTxPkt`, `esf_buf_alloc`, `wDev_AppendRxBlocks`) can't be patched | The production path doesn't call them. Only the dormant HW-encrypt bridge does |
| R4 | `hw_aes` compiles for the C5 with the C6's PCR offsets (§2.5) | Closed in M3 (#1327): chip cfg, C5 PCR words, self-test on silicon |
| R5 | Reversed C6 ABI (ioctl 23, `ic_set_vif` args) may differ on the C5 | M3 did not need it: the vendor's STA-mode start plus promiscuous all-frames RX gives own-MAC auto-ACK on the C5 (protected unicast arrives once `CRYPTO_CTRL0` is cleared, §2.5) |
| R6 | One RF chain: 5 GHz Wi-Fi and BLE provisioning time-share it | M5 re-measures the coex yield. Provisioning can complete on 2.4 GHz before the move to 5 GHz |
| R7 | No 5 GHz AP on the rigs | A second C5 DUT as the AP (M5). A rig AP is a host change and goes to the owner |
| R8 | Only 3 C5 units, all on rig-4 | C5 tests reserve by `sku=esp32c5`. A down unit is a CI failure, never a skip |
| R9 | ISR detach on a CLIC chip | Retired by M1: map 17 → 0, and the vendor receives 0 frames afterwards |
| R10 | Regulatory: transmitting on DFS channels without radar detection | Mesh and active scan stay on non-DFS UNII-1/3. Country code is set explicitly |
