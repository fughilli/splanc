# splanc.mini firmware bring-up notes

**Only the items in §0.1 have been observed on hardware** (Kevin's first rev-1 board, 2026-12-21/22). Everything else is unconfirmed: it comes from the atopile design sources or from datasheet knowledge. Datasheet facts are labelled *(datasheet, not from design)*. Items marked **[rec]** are my recommendations, not design intent.

## 0. Which design this describes

| Item | Value |
| --- | --- |
| Project | `/workspace/home/.cache/atopile/projects/splanc-mini-prod-20261118` in container `atopile-dev-kb-monopile_rf-toolkit-8057b679-workspace-1` (git repo, 650 auto-commits titled "snapshot", author `pepper <pepper@atopile.io>`) |
| **Target snapshot** | **`7f468c1` (2026-12-02 17:06:44 UTC).** It is the commit that added the JLC manufacturing outputs. `default.manufacturing.json` records source commit `0010bba` (one second earlier); `0010bba..7f468c1` adds only manufacturing files. This is taken to be what was ordered. |
| Read method | `git show 7f468c1:<path>`, read only. Nothing was checked out or built. |
| Board | 68 x 55 mm, R3 corners, 4 layers, ENIG, matte black (`main.ato` and the manufacturing JSON). The README's "70 x 55" and `docs/routing-status.md` (source project) are stale. |
| HEAD vs 7f468c1 (circuit) | **One circuit change only:** `2f853b5` (2026-12-22 00:17 UTC) rewires every button (SideButton) to fix the confirmed short. See §9. The rest of HEAD's changes are enclosure/mechanical builds, render and photo assets, footprint script comments, and a build-time contact check. Every other `src/` circuit file, `README.md`, `docs/test-lands.md`, `docs/qwiic-efuse*.md` and `docs/power-routing/` is byte-identical between 7f468c1 and HEAD. |
| Directory name | "prod-20261118" is misleading. The 2026-11-18 commits (`fc80409`/`8d34c93`) are a **different circuit**: no I/O expander, LED EN/FAULT on GPIOs, Qwiic on the main bus, TPS259474**A**. See Appendix A. |

Kevin's bench board matches 7f468c1 in the one place tested so far: the SideButton fault reproduces exactly (§9). **Kevin should still confirm** that the board is the 7f468c1 build. Quick check: U25 (AW9523B, TQFN-24) at about (25.6, 26.6), U27 (TPS2552-1, SOT-23-6) at (15.2, 2.85) and U28 (TMP117) at (12.9, 16.3) appear in the 7f468c1 CPL and are missing on a 11-18 board.

### 0.1 Bench findings to date (rev-1 board, 7f468c1)

Sources: Kevin's messages in `conv_attendant.jsonl` and `conv_01MADGDGD6000CXTFQ0ERYN9E7.jsonl`. I skimmed all agent conversations modified 12-17 to 12-22; no other splanc.mini bench findings appear in them.

| Time (UTC) | Finding | Consequence |
| --- | --- | --- |
| 12-09 19:15 (desk D-134) | JLC flagged **R105** and **C127** for clipping the ESP32 module body. Decision: R105 to be hand-fitted on this order. | §0.2 |
| 12-21 23:42 | Boards arrived. **R105 was not populated by the vendor**; C127 was placed. | R105 missing unless Kevin has hand-fitted it: §0.2 |
| 12-21 23:51 | Powered: PWR and STAT LEDs both dim, no USB device (known-good cable) | consistent with the MCU held in reset |
| 12-22 00:01 | **EN = 0 V at TP15** | §9 |
| 12-22 00:06 | **TL3340 continuity: outer legs 1 and 3 shorted** | §9: wiring bug confirmed |
| 12-22 00:23 | **Buttons depopulated → ESP32 serial port enumerates** | MCU, 3V3 and native USB path work. No buttons on this board. |
| 12-22 00:23 | Kevin: move R105 and C127 so they don't clip the RF module and can be assembled next spin | layout-only for rev 2 |

Not yet observed: any rail voltage other than "3V3 up" (inferred from the LEDs and enumeration), I2C, LED rail, eFuses, PD contract or sensors.

### 0.2 Assembly-specific parts (rev 1)

| Ref | What it is (7f468c1) | Rev-1 status | What firmware sees |
| --- | --- | --- | --- |
| **R105** | `usb.pd.cc_fault_pullup`: **100 kΩ 0402** (C25741) from the TPS25730 `LDO_3V3` to `nFAULT_IN`, the pull-up for the TPD6S300A `nFLT` CC/SBU over-voltage fault output. At (16.4, 28.89). | **Not populated by JLC**, to be hand-fitted (check whether Kevin did) | With R105 missing, `nFAULT_IN` floats, since TPD6S300 nFLT is open drain. Whether the TPS25730 has an internal pull on that pin is **not in the design; unverified**. Possible effects: the PD controller sees a phantom CC fault (contract refused or dropped, sink disabled, hard resets), or nothing at all. The board did power up and enumerate, so the sink path works at least at the 5 V level. **[rec]** Fit R105 before PD/12 V testing. Meanwhile, log TPS25730 status at 0x20 and watch VSYS (TP31) for drop-outs when the source offers > 5 V. |
| C127 | `usb.pd.input_dec[3]`: 1 µF 50 V 0805 (CL21B105KBFNNNE) on raw VBUS, one of five input caps. At (9.95, 28.14), pad partly under the U13 body. | **Placed** by JLC | None (VBUS decoupling). Check for a solder bridge to U13 pads 13/14 (USB_DN/DP) nearby, because the D6 ESD part is 0.25 mm from pad 14 (`docs/d135`). USB enumerates, so probably fine. |
| R106 | Qwiic INA226 (U26, 0x4F) ALERT pull-up, 10k 0603 to +3V3 → `QWIIC_ALERT_N` → AW9523B P0_7 | In the rev-1 BOM/CPL (13.0, 6.4); placement status not reported. HEAD DRC flags "No pad under body" against U26. | If missing: P0_7 floats, giving spurious EXP_INT_N interrupts and random "Qwiic alert". **[rec]** Mask P0_7 (07H/06H bit 7) until verified. |
| C92 | U26 INA226 VS decoupling, 100 nF 0402 | In the rev-1 BOM/CPL (8.8, 3.6); status not reported; same DRC flag | If missing: the 0x4F INA226 may be noisy or unreliable on I2C. Check it answers at 0x4F. |

The "No pad under body" items are from HEAD's DRC (the conversation of 12-22). They are layout and assembly issues; the circuit is unchanged.

Stale or contradictory docs (do not trust them over the ato): the README names a USB4105 connector, TPS259474A, a Qwiic port on I2C0 and connector refs CN1/CN2 for the LED ports. The BOM has a BXCONN TYPE-C-24P-IPX8 (USB1), TPS259474L, a separate Qwiic bus, **CN1 = the Qwiic JST** and **U2/U6 = the DEGSON LED ports**.

Key refdes (BOM/CPL @7f468c1 plus docs):

| Ref | Part | Role |
| --- | --- | --- |
| U13 | ESP32-C6-WROOM-1-N8 | MCU |
| U23 | TPS25730DREFR | PD sink |
| U22 | TPD6S300A | CC protection |
| U1 | TPS552882 | LED-rail buck-boost |
| Q3, Q5 | NTMFS5C628NL | its buck-leg FETs |
| L1 | SRP1038A 4.7 µH | its inductor |
| Q1 | MMBT3904 | 12 V select switch |
| U10 | AP63205 | 5 V logic buck |
| U12 | TLV62569 | 3V3 buck |
| U24 | TPS7A2030 | 3.0 V analog LDO |
| U19 | TLV70018 | 1.8 V mic LDO |
| U4, U8 | TPS259474L | LED-port eFuses |
| U3, U7, U14, U26 | INA226 | U26 is the Qwiic monitor; U14 is probably the rail monitor (it moves with shunt R29 in the source project's docs/power-routing). The ch0/ch1 mapping is unconfirmed. |
| U25 | AW9523B | I/O expander |
| U27 | TPS2552-1 | Qwiic switch |
| U28 | TMP117 | board thermometer by Q3 |
| U21 | ICM-42670-P | IMU |
| U15 | BMP580 | barometer |
| U16 | MMC5603NJ | compass |
| MIC1 | T5848 | microphone |
| U5, U9, U17, U18, U20 | SN74LVC1T45 | level translators |
| SW1 | boot | at (42, 3.5) |
| SW2 | reset | at (34, 3.5) |
| SW3 | user1 | at (50, 3.5) |
| SW4 | user2 | at (58, 3.5) |
| LED1 | green | power indicator |
| LED2 | orange | status indicator |

---

### 0.3 Firmware bring-up results (rev-1 board, 2026-12-21)

Measured with the splanc.mini firmware build (`flash_esp32c6_netstack_splancmini`).

- **On-board bus** (LP I2C, IO6/IO7): all four INA226 (0x40, 0x41, 0x45, 0x4F), the AW9523B (0x5A) and the TMP117 (0x48, id 0x0117) answer. The ICM-42670-P (0x68, WHO 0x67) reads |a| = 0.98 g at rest. The MMC5603 and BMP580 have no driver yet.
- **Qwiic bus** (IO2/IO3, power switched by IO8): a splanc.touch at 0x30 works through the driver VM.
- **PD:** a 20 V battery pack gives a 20 V / 3.25 A contract. The TPS25730's 0x35 (active RDO) register returns 12 bytes, not the 4 in the TRM. A plain USB-A source gives no contract: the board budgets 5 V / 900 mA.
- **12 V rail:** 11.7-11.8 V at the 12 V setpoint (design 11.9 V), 5.05-5.08 V at 5 V. A WS2811 string on port 1 runs at 11.79 V.
- **Setpoint step resets the board on 5 V USB.** Switching IO15 straight to 12 V pulls the USB input down within about 1 ms: the converter has no soft start on a setpoint change and slews into 80 µF at its ~10 A limit. The firmware ramps instead: 40 kHz PWM on IO15 swept 0-100 % over 300 ms, with the ports off. The rail then rises from 10.0 to 11.7 V and the board stays up on 5 V / 900 mA USB. If a switch ever resets the board, it boots at 5 V (NVS `mini_r12try`).
- **Coil whine:** an audible tone that moves between about 10.5 and 17 kHz with the load, from the board. MODE = 24.9k (R23) selects PFM at light load, and that is the converter's burst rate. Datasheet SLVSFC5 Table 7-2: 0 Ω = internal VCC + forced PWM. **[rec]** R23 → 0 Ω on rework and in rev 2 (not yet tried). A separate steady 1.5-2.5 kHz band is unexplained (WS2811 PWM loading the output caps is a guess).

## 1. MCU and full pin map

ESP32-C6-WROOM-1-**N8** (8 MB flash), powered from +3V3, with 100 nF + 10 µF decoupling. The module's GPIOs are all used: there are **no free GPIOs**.

| GPIO (module pin) | Net | Function | Dir | On-board pull / load | Active level | Strap / boot notes |
| --- | --- | --- | --- | --- | --- | --- |
| IO0 (8) | `led0_data`, TP11 | LED port 0 WS2812 data → U-LVC1T45 → 33 Ω → U2 pin 2 | out | none | data | not a strap. Also XTAL_32K_P *(datasheet, not from design)*; there is no 32 kHz crystal. |
| IO1 (9) | `led1_data`, TP12 | LED port 1 data | out | none | data | not a strap (XTAL_32K_N) |
| IO2 (27) | `QWIIC_SDA` | HP I2C0 SDA, Qwiic-only bus | od | 2k to **QWIIC_3V3** (switched; unpowered while the port is off) | – | not a strap |
| IO3 (26) | `QWIIC_SCL` | HP I2C0 SCL | od | 2k to QWIIC_3V3 | – | not a strap |
| IO4 (4) | `EXP_INT_N`, TP44 | AW9523B INTN | in | 10k pull-up to 3V3 | low | MTMS strap (SDIO sampling edge only): reads 1, harmless |
| IO5 (5) | `EXP_RESET_N`, TP45 | AW9523B RSTN | out | 10k pull-down to GND | low = expander in reset | MTDI strap (SDIO edge only): reads 0, harmless |
| IO6 (6) | `I2C_SDA`, TP13 | on-board I2C SDA (design intends **LP I2C**) | od | 2k to **+3V3A (3.0 V)** | – | not a strap |
| IO7 (7) | `I2C_SCL`, TP14 | on-board I2C SCL (LP I2C) | od | 2k to +3V3A | – | not a strap |
| IO8 (10) | `QWIIC_EN_N`, TP41 | Qwiic port switch EN (TPS2552-1, active low) **and** download strap | out | 10k pull-up to 3V3 | **low = port ON** | Strap: must be 1 for serial download; the pull-up guarantees it. Port stays off through reset, ROM and download. |
| IO9 (15) | `boot_n`, TP16 | BOOT button SW1 | in | 10k pull-up to 3V3 | low = pressed | **Boot strap**: 0 at reset means download mode. **Rev 1: SW1 shorts it to GND (confirmed bug, §9). Depopulate SW1.** |
| IO10 (11) | status LED (LED2, orange) cathode | indicator | out | 10k pull-down at the cathode; anode 2k to 3V3 | **low = on**, high = off | Dimly lit (~0.1 mA) while hi-Z (reset or pre-firmware) |
| IO11 (12) | power LED (LED1, green) cathode | indicator | out | same | low = on | same |
| IO12 (13) | `USB_DN` | native USB D- (USB-Serial-JTAG), TPD2EUSB30A ESD | – | – | – | – |
| IO13 (14) | `USB_DP` | native USB D+ | – | – | – | – |
| IO15 (23) | `PLED_SEL_12V`, TP47 | LED-rail setpoint: **high = 12 V**, low/float = 5 V | out | 100k pull-down (plus 10k into Q1's base, 100k B-E) | high = 12 V | Strap (JTAG source select, used only if that eFuse is burned); the pull-down reads 0. **[rec]** Do not burn EFUSE JTAG_SEL. |
| IO18 (16) | `mic_sck` | I2S BCLK → SN74LVC1T45 → T5848 SCK (1.8 V) | out | none | – | – |
| IO19 (17) | `mic_ws` | I2S WS → translator → T5848 WS | out | none | – | – |
| IO20 (18) | `mic_sd` | I2S data in, from T5848 SD via translator | in | 100k pull-down on the mic side of the translator | – | – |
| IO21 (19) | `imu_int` | ICM-42670-P INT1 | in | **none** | configurable | **[rec]** Set INT1 push-pull, or enable the C6 internal pull-up (see §4). |
| IO22 (20) | `user1_n`, TP17 | user button SW3 | in | 10k pull-up | low = pressed | Rev 1: reads 0 permanently while SW3 is fitted (§9) |
| IO23 (21) | `user2_n`, TP18 | user button SW4 | in | 10k pull-up | low = pressed | Rev 1: same (§9) |
| TXD0 / GPIO16 (25) | `uart_txd`, TP19 | UART0 TX (boot log) | out | none | – | EOL pad only, no connector |
| RXD0 / GPIO17 (24) | `uart_rxd`, TP20 | UART0 RX | in | none | – | EOL pad only |
| EN (3) | `reset_n`, TP15 | chip enable, RESET button SW2 | in | 10k pull-up + 100 nF to GND | low = reset | **Rev 1: SW2 holds EN at 0 V (bench-confirmed); depopulate SW2.** Reset via TP15 to GND. |
| pin 22 | NC | – | – | – | – | – |

GPIO16 = TXD0 and GPIO17 = RXD0 are *(datasheet, not from design)*; the part file names only TXD0/RXD0.

Boot straps summary *(strap semantics from datasheet; pulls from design)*:

| Strap | Board state | Effect |
| --- | --- | --- |
| GPIO9 | 10k pull-up | 1 = SPI boot. Button pulls it to 0 = download (when the button works). |
| GPIO8 | 10k pull-up | 1; required for joint download boot when GPIO9 = 0 |
| GPIO15 | 100k pull-down | 0; JTAG-source select (eFuse-gated) |
| MTMS (GPIO4) / MTDI (GPIO5) | 1 / 0 | SDIO sampling edge only; unused |

Flashing and console: native USB (USB-Serial-JTAG) through USB-C, or UART0 on EOL pads TP19/TP20 (plus TP15 EN and TP16 IO9 for auto-reset by a fixture). The board has no USB-UART bridge and no auto-reset transistors.

**Two I2C controllers** (design intent, `mcu.ato` and `docs/qwiic-efuse.md`): the on-board bus uses **LP I2C** on IO6/IO7 (the C6 LP I2C pins are fixed to those pads and the controller is master-only). The Qwiic bus uses **HP I2C0** on IO2/IO3.

- **[rec]** Confirm that your ESP-IDF version supports `LP_I2C_NUM_0` in `i2c_new_master_bus` from the HP core.
- **[rec]** Fallback: time-share HP I2C0 between the two pin pairs through the GPIO matrix. HP I2C on IO6/IO7 also works, since the GPIO matrix reaches every pad.
- **[rec]** Start at 100 kHz.

---

## 2. LED power path

```
VSYS 5-20 V ─ U1 TPS552882 buck-boost ─ VOUT ─ R29? 10 mΩ shunt (rail INA226 0x45) ─ +PLED (5.0 / 11.9 V)
   +PLED ─┬─ 10 mΩ shunt ─ INA226 0x40 ─ U4 TPS259474L ─ LED0_RAIL ─ U2 pin 1   (pin 2 data, pin 3 GND)
          └─ 10 mΩ shunt ─ INA226 0x41 ─ U8 TPS259474L ─ LED1_RAIL ─ U6 pin 1
P5V (fixed 5 V, AP63205) ─ SN74LVC1T45 VCCB ─ 33 Ω ─ port data pin 2   (data never rides +PLED)
```

### Converter (U1, TPS552882, `src/power/system_5v.ato`)

| Item | Design value |
| --- | --- |
| Enable | EN/UVLO = 100k/100k divider from VSYS. **Not MCU-controlled.** On whenever VSYS is present (threshold ≈ 2 x EN threshold, about 2.3-2.5 V VSYS *(datasheet, not from design)*). |
| Mode | MODE = 24.9k (R23) to GND: internal VCC LDO, **PFM** at light load. Audible whine on rev 1: R23 → 0 Ω for forced PWM (§0.3) |
| Frequency | FSW = 100k ‖ 100k = 50k → 400 kHz; DITH_SYNC to GND |
| Current limit | ILIM = 31.6k: "10.44 A average inductor limit" |
| Output current sense | ISP/ISN across the same 10 mΩ output shunt the rail INA uses. CDC and nCC are open (no cable-drop compensation). |
| PG | open drain, **10k pull-up to 3V3, not read by the MCU** ("pulled up but not read on Mini"). Only at TP46 `pled_pg`. |
| **5 vs 12 V selection** | **Feedback-divider switch, not I2C.** FB top 100k, bottom 31.6k → 1.2 V x (1 + 100/31.6) = **5.0 V**. IO15 high turns on Q1 (MMBT3904; 10k base resistor, 100k B-E), which parallels 17.4k onto the bottom leg: 31.6k ‖ 17.4k = 11.22k → **11.9 V**. 100k pull-down on IO15 keeps 5 V in reset. FB is taken from the load side of the shunt. |
| Rule (design) | "Change the setpoint only with both LED eFuses OFF and the strips unloaded." |
| Output caps | 8 x 10 µF 50 V 1206 + 100 nF |
| Compensation | 2k + 47n + 47n series, 330 p pole: "preliminary averaged-model design, must be bench-validated at BOTH setpoints" |

### Current sense (INA226 x 4, all on the on-board bus)

| Addr | Strap | Shunt | Measures | ALERT |
| --- | --- | --- | --- | --- |
| 0x40 | A0 = A1 = GND | 10 mΩ 1 % 0.5 W 0805 (CSRF0805FT10L0) | port 0. IN+ = +PLED, IN- / VBUS = load side of shunt (before eFuse) | wire-ORed onto `led0_fault` (10k to 3V3) → AW9523B P0_4 |
| 0x41 | A0 = 3V3, A1 = GND | 10 mΩ (same) | port 1 | `led1_fault` → P0_5 |
| 0x45 | A0 = A1 = 3V3 | 10 mΩ 1 % 1 W 1206 (STE1206M1W0R010F) | total LED rail: IN+ = converter VOUT, IN- / VBUS = +PLED | **left open** |
| 0x4F | A0 = A1 = SCL | 50 mΩ 1 % 0805 | Qwiic port: IN+ = QWIIC_SW, IN- / VBUS = QWIIC_3V3 | `QWIIC_ALERT_N` (10k to 3V3) → P0_7 |

The channel INA VBUS pins sit **before** the eFuse. They read +PLED minus the shunt drop, not the port voltage; the port voltage is visible only at TP9/TP10 and TP25/TP26.

INA226 programming *(datasheet, not from design)*:

| Item | Value |
| --- | --- |
| Shunt LSB / full scale | 2.5 µV, ±81.92 mV |
| Bus LSB / full scale | 1.25 mV, 36 V max |
| CAL formula | CAL = 0.00512 / (Current_LSB x R_shunt) |
| 10 mΩ shunts | Current_LSB = 100 µA → CAL = 5120 (full scale ≈ 8.19 A) |
| 50 mΩ Qwiic shunt | Current_LSB = 50 µA → CAL = 2048 |
| ID registers | 0xFE = 0x5449, 0xFF = 0x2260 |
| Alert setup | Mask/Enable 0x06, Alert Limit 0x07. ALERT is inactive until configured. APOL = 0 is active low (required here: open-drain wire-OR). |

### eFuses (U4, U8: TPS259474**L**, latch-off; `src/led/led_channel.ato`)

| Item | Design value |
| --- | --- |
| EN/UVLO | from AW9523B P1_0 / P1_1 (push-pull 3V3), plus 100k pull-down. Threshold 1.20 V rising. **Active high.** |
| ILM | 2k ‖ 10k = 1.667k → **ILIM ≈ 2.0 A** (EC table at 1.65k: 1.80 / 2.03 / 2.20 A). Circuit breaker above ILIM; fast trip above about 2x. ITIMER open = minimum overcurrent blanking. |
| Fault response | **Latch-off** for circuit-breaker and thermal trips. Clears only when EN goes below VSD(F) 0.45 V (min) or VIN goes to 0 V. A UVLO-level dip does **not** clear it. OVLO is not latched. |
| OVLO | 100k over (10k ‖ 100k) from IN: trips at **14.4 V**, recovers at 13.1 V |
| dV/dt | 10 nF → 0.2 V/ms: 12 V in about 60 ms, 5 V in about 25 ms; 1 mF of strip bulk draws about 0.2 A of inrush |
| PG / PGTH | PGTH 100k / 42.2k from OUT: PG at 4.04 V rising, 3.67 V falling (valid at both setpoints). PG is open drain, **wire-ORed with the INA226 ALERT** onto `ledN_fault` (10k to 3V3). |
| Port bulk | 4.7 µF 25 V at the connector |
| Max current per port | **2.0 A nominal trip, 1.80 A minimum.** Routing envelope is 2 A RMS per port and 4 A total +PLED. |
| Power budget (design sim) | 12 V strips from a 9 V x 3 A contract: 1.08 A per strip, "firmware has to cap the strips to this". The 12 V x 2 x 2 A = 48 W case needs the 20 V x 3 A contract. |
| **[rec]** Firmware limit | Cap each port at ≤ 1.6 A continuous (below the 1.80 A minimum trip) and the total from the PD budget: P_strips ≤ 0.96 x P_contract − about 5.4 W logic worst case. |

### LED data path

| Item | Design |
| --- | --- |
| Signal chain | IO0/IO1 (3.3 V) → SN74LVC1T45, VCCA = 3V3, VCCB = **P5V** (fixed 5 V, never +PLED), DIR tied to VCCA (A→B) → 33 Ω series → connector pin 2 |
| Taps | TP11/TP12 (MCU side), TP39/TP40 (connector side) |
| Driver | **[rec]** RMT (or SPI) on IO0/IO1 |
| Back-powering | The shifter is always powered from P5V, so the data pin can drive 5 V into a strip whose rail the eFuse has cut, back-powering the first pixel. **[rec]** Drive data low whenever the channel is disabled or faulted. |
| 12 V strips | 12 V (WS2811 / WS2815-class) strips take 5 V data *(datasheet, not from design)* |

---

## 3. Fault detection

The MCU reads no fault signal directly. Every channel or Qwiic fault reaches the MCU through the AW9523B (§3a), whose INTN is on IO4.

| Signal | Source | Path | Polarity | Design or rec | What firmware should do |
| --- | --- | --- | --- | --- | --- |
| `led0_fault` / `led1_fault` (TP7/TP8) | eFuse PG **OR** INA226 ALERT (open-drain wire-OR, 10k to 3V3) | AW9523B P0_4 / P0_5 → INTN → IO4 | **low = fault OR channel off/starting/below PGTH** (design) | design | Qualify with EN: ignore while EN is low and during the dV/dt ramp (**[rec]** 100 ms at 12 V). If low while enabled and settled, read the INA226 (Mask/Enable AFF/CVRF flags and bus voltage) to split OC/ALERT from an eFuse trip. On an eFuse trip, drive EN low, wait, then retry with backoff (**[rec]**: ≥ 1 s, at most N tries, then lock out and report). |
| eFuse overcurrent / thermal trip | U4/U8 internal | appears as PG low (latched) | low | design | Same retry: P1_x low (VOL 70 mV < VSD(F) 0.45 V), then high |
| eFuse OVLO (> 14.4 V) | U4/U8 | PG low; not latched | low | design | Means a converter fault. **[rec]** Turn both ENs off, force IO15 low, read the rail INA, and do not re-enable automatically. |
| INA226 ALERT (ch0/ch1) | INA226 Mask/Enable | onto the fault line | active low (APOL = 0) | design wiring, **[rec]** config | **[rec]** Program a shunt-over-voltage (SOL) limit below the eFuse trip (for example 1.7 A → 17 mV) for a soft warning, plus bus-under-voltage for droop |
| Rail INA 0x45 ALERT | – | **not connected** | – | design | Poll it: bus voltage (+PLED droop) and current |
| `QWIIC_FAULT_N` (TP42) | TPS2552-1 FAULT (open drain, 7.5 ms deglitch, latch-off) | P0_6, 10k to always-on 3V3 | low = fault | design | Retry: IO8 high, then low (**[rec]** with backoff) |
| `QWIIC_ALERT_N` (TP43) | Qwiic INA226 0x4F ALERT | P0_7, 10k to 3V3 | low | design wiring | **[rec]** Configure SOL or BUL limits as needed |
| TPS552882 PG (`pled_pg`, TP46) | U1 | **not read by the MCU**, TP46 only | high = good (open drain, 10k to 3V3) | design | **[rec]** Infer from the rail INA: +PLED within ±5 % of 5.0 / 11.9 V |
| FET temperature | TMP117 U28 at 0x48, next to Q3 (reads copper, not junction) | I2C, **ALERT left open: poll** | – | design | **[rec]** Poll at 1 Hz. Derate strip brightness above 85 °C board temperature and shut strips off above 100 °C. These thresholds are recommendations, not design values. Design data: Q3 TJ max 175 °C, RθJC 1.3 K/W; ambient inside the sealed enclosure is assumed 60 °C. |
| Converter / logic UVLO | U1 EN/UVLO divider (about 2.4 V VSYS); AP63205 EN = VIN; TLV62569 EN = VIN | none to the MCU | – | design | Watch VSYS indirectly: rail INA bus voltage, and the TPS25730 status over I2C |
| eFuse UVLO | EN/UVLO is driven by logic, so it acts as enable only | – | – | design | – |
| TPS2552-1 UVLO | 2.35 V on +3V3 (doc) | – | – | design | – |
| PD faults (TPD6S300 nFLT → TPS25730 nFAULT_IN) | handled inside the PD controller | not to the MCU. nSINK_EN and CAP_MIS are unconnected and have no test land. | – | design | **[rec]** Read the PD status registers at 0x20 |
| Thermal shutdown in U1, U4/U8, U27, U23 | internal | none | – | datasheet | An eFuse/Qwiic thermal trip shows as fault/PG; U1 thermal shutdown shows as +PLED collapse on the rail INA |

### 3a. AW9523B I/O expander (U25, I2C 0x5A), complete

Sources: `src/mcu/io_expander.ato`, `src/led/led_channel.ato`, `src/sensors/qwiic.ato`, `docs/qwiic-efuse.md` §1/§3 (all identical at 7f468c1 and HEAD). Datasheet citations in the design are Awinic AW9523B V1.1.1 (Chinese edition).

Supply and straps: VCC = +3V3 with 1 µF; AD1 = VCC, AD0 = GND → **0x5A** (`10110 AD1 AD0`). Its I2C lines are on the on-board bus (pull-ups to 3V3A, 3.0 V).

| Pin (pkg) | Port | Net | Role | Polarity | Reset/POR state (design, AD1 = 1, AD0 = 0) | Firmware config |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | P1_0 | `led0_en` (TP49) → U4 EN/UVLO, + 100k pull-down | **channel 0 enable** | high = ON | push-pull output, **driving 0** | keep as output (05H bit 0 = 0); write 03H bit 0 |
| 2 | P1_1 | `led1_en` (TP50) → U8 EN/UVLO, + 100k pull-down | **channel 1 enable** | high = ON | push-pull, 0 | 03H bit 1 |
| 3, 4 | P1_2, P1_3 | NC | spare | – | push-pull, 0 | leave as outputs |
| 14-17 | P1_4..P1_7 | NC | spare | – | push-pull, **1** | leave |
| 5-8 | P0_0..P0_3 | NC | spare | – | open-drain, 0 | leave; mask their interrupts |
| 10 | P0_4 | `led0_fault` (TP7), 10k to 3V3 | **fault input** ch0 (eFuse PG ‖ INA 0x40 ALERT) | low = fault/off | open-drain, Hi-Z | input: 04H bit 4 = 1 |
| 11 | P0_5 | `led1_fault` (TP8), 10k to 3V3 | fault input ch1 | low = fault/off | Hi-Z | 04H bit 5 = 1 |
| 12 | P0_6 | `QWIIC_FAULT_N` (TP42), 10k to 3V3 | Qwiic TPS2552-1 FAULT | low = fault | Hi-Z | 04H bit 6 = 1 |
| 13 | P0_7 | `QWIIC_ALERT_N` (TP43), 10k to 3V3 | Qwiic INA226 ALERT | low = alert | Hi-Z | 04H bit 7 = 1 |
| 22 | INTN | `EXP_INT_N` → **IO4**, 10k pull-up to 3V3 (TP44) | interrupt | open drain, active low | released | – |
| 23 | RSTN | `EXP_RESET_N` ← **IO5**, 10k pull-down + internal 100k pull-down (TP45) | hardware reset | low = reset (>20 µs resets, <10 µs filtered) | held in reset until IO5 is driven high | – |
| 18 / 24 | AD0 / AD1 | GND / 3V3 | address + reset defaults | – | – | – |
| 9, 25 | GND, EP | GND | – | – | – | – |

**Power-on defaults** (design, citing AW p.10-11, p.16-17; the register map is *(datasheet, not from design)* where not quoted in the design):

- **All 16 pins come up as OUTPUTS** (Config 04H/05H = 00H), **not inputs**. The default output levels are set by AD1/AD0. With this strap, P1_0/P1_1 (the ENs) are **driven low** and P0_4..P0_7 (the fault inputs) are **Hi-Z**. So the enables do not float at reset: they are driven 0 by the expander once it leaves reset. While RSTN is low or VCC is off, each EN is held off by its 100k pull-down. The 10k on RSTN keeps the expander in reset whenever IO5 is not driven, which covers ESP reset, ROM and download mode.
- **Port 0 is open-drain by default** (GCR 11H bit 4 = 0); Port 1 is always push-pull. The design deliberately put the ENs on P1, so no GCR write is needed. **[rec]** Never set GCR bit 4 (P0 push-pull). With P0 pins as outputs that would make the expander actively drive the wire-OR fault nets.
- LED-mode registers 12H/13H reset to FFH = GPIO mode, so no pin sinks LED current.
- Interrupt enables 06H/07H reset to 00H = enabled. INTN fires on a change of any **input-configured** pin (8 µs deglitch) and clears when the matching input port (00H/01H) is read.
- Software reset: write 00H to 7FH (same as RSTN). The ID register 10H reads 0x23 *(datasheet, not from design)*.

**Init sequence** (design, `docs/qwiic-efuse.md` §3, with my additions marked):

1. Drive IO5 high (release RSTN). Recovery is 1 µs.
2. Write 04H = 0xF0 (P0_4..P0_7 become inputs). 05H stays 0x00.
3. **[rec]** Write 03H = 0xF0 (keep P1_4..7 at their default 1 and both ENs 0) before anything else touches port 1.
4. **[rec]** Mask unused interrupts: 06H = 0x0F, 07H = 0xFF.
5. Read 00H to clear INTN. Configure IO4 as a falling-edge (or low-level) interrupt.
6. Enable a port: set 03H bit 0/1, using read-modify-write on a shadow copy.

Note on fault-line low level (design doc): when +PLED is unpowered and EN is low, the eFuse PG sits at 0.67-1.0 V, which is in the AW9523B's undefined input band. This only happens with the channel off, when firmware ignores the line anyway.

---

## 4. Sensor suite

On-board bus, IO6/IO7, 2k pull-ups to **+3V3A (3.0 V)**. The Qwiic bus is separate (§6b).

| Addr | Part (ref) | Supply | Strap | IRQ / other pins | Init quirks |
| --- | --- | --- | --- | --- | --- |
| 0x20 | TPS25730D PD sink (U23) | VIN_3V3 = +3V3 (plus its own LDO from VBUS) | ADCIN1/2 | – | See §6 |
| 0x30 | MMC5603NJ compass (U16) | 3V3A, 100 nF + 4.7 µF | fixed address | none | Product ID reg 0x39 = 0x10. Needs a SET/RESET pulse for offset removal; continuous mode needs ODR plus the cmm_freq_en/cmm_en bits *(datasheet, not from design)*. Sits near high-current loops; calibrate in situ with strips at a fixed load. |
| 0x40 / 0x41 / 0x45 / 0x4F | INA226 x 4 | +3V3 | see §2 | ALERT: §3 | Program CAL first, or the current/power registers read 0 |
| 0x46 | BMP580 barometer (U15) | 3V3A via a 10 Ω series resistor; VDDIO = VDD | SDO = GND → 0x46; CSB = VDDIO (I2C) | INT left **open** | CHIP_ID reg 0x01 = 0x50. Wait for POR (check status/NVM-ready) before configuring ODR and OSR *(datasheet, not from design)*. |
| 0x48 | TMP117 board thermometer (U28, next to Q3) | +3V3 | ADD0 = GND | ALERT **open: poll** | Device ID reg 0x0F = 0x0117 *(datasheet, not from design)*. Reads PCB copper temperature. |
| 0x5A | AW9523B (U25) | +3V3 | AD1 = 1, AD0 = 0 | INTN → IO4 | §3a. Invisible until IO5 is driven high (held in reset). |
| 0x68 | ICM-42670-P IMU (U21) | VDD = VDDIO = 3V3A; 100 nF, 10 nF, 4.7 µF | AD0 = GND → 0x68; CS = VDDIO (I2C); FSYNC = GND | INT1 → **IO21, no pull-up on board** | WHO_AM_I reg 0x75 = 0x67. Accel and gyro are off until written via PWR_MGMT0. INT1 resets to open-drain, active-low *(datasheet, not from design; verify)*. **[rec]** Set INT_CONFIG to push-pull or enable the IO21 internal pull-up. |
| – | T5848 I2S mic (MIC1) | 1.8 V from TLV70018 (EN tied on) fed from 3V3A | L/R = GND; WAKE and THSEL not connected | I2S: IO18 SCK, IO19 WS → 3.0 V→1.8 V translators; SD → 1.8→3.0 V translator → IO20 | Design: "acoustic activity detection is not used". L/R = GND puts data on the left slot (WS low) *(datasheet, not from design)*. The SCK frequency selects the mic's power mode *(datasheet)*; pick it inside the T5848 datasheet ranges. The SD line has a 100k pull-down on the mic side. |

Expected **on-board I2C scan** (with IO5 high): **0x20, 0x30, 0x40, 0x41, 0x45, 0x46, 0x48, 0x4F, 0x5A, 0x68** (10 devices).

- With IO5 low, 0x5A is missing.
- If +3V3A (TP48) is down, the **whole bus is dead**, because the pull-ups sit on 3V3A.

No device has a reset or enable pin wired to the MCU except the AW9523B (IO5) and the Qwiic switch (IO8). The mic LDO and the analog LDO are always on.

---

## 5. Buttons and indicators

| Button | Ref, position | Net / GPIO | Pull | Active | Boot strap? | EOL pad |
| --- | --- | --- | --- | --- | --- | --- |
| RESET | SW2, (34, 3.5) | EN | 10k pull-up + 100 nF | low | resets the chip | TP15 |
| BOOT | SW1, (42, 3.5) | IO9 | 10k pull-up | low | **yes**: low at reset = download mode | TP16 |
| USER1 | SW3, (50, 3.5) | IO22 | 10k pull-up | low | no | TP17 |
| USER2 | SW4, (58, 3.5) | IO23 | 10k pull-up | low | no | TP18 |

All four are TL3340AF160QG side-actuated switches facing the south edge. There is no touch sensing on this board.

Indicators: LED1 (green, "power") on IO11 and LED2 (orange, "status") on IO10. Both are active-low sinks: anode 2k to 3V3, cathode 10k to GND.

| Drive state | Current | Look |
| --- | --- | --- |
| hi-Z | ~0.1 mA | dim on |
| low | ~0.65 mA | on |
| high | – | off ("lights-out") |

**Rev 1 (7f468c1): every button is a permanent short to GND while fitted. This is bench-confirmed for EN, and IO9/IO22/IO23 have identical wiring (§9).** On Kevin's board the buttons are depopulated: reset = TP15 to GND, boot = TP16 held low.

---

## 6. Power input

### 6a. PD sink (U23 TPS25730D, `src/power/pd_input.ato`)

| Item | Design |
| --- | --- |
| Connector | BXCONN TYPE-C-24P-IPX8 (sealed, 6 A), USB1 on the west edge. VBUS TVS: ESTVS2200. CC protection: TPD6S300A, powered from the PD controller's LDO_3V3, with dead-battery Rd. Do **not** add external 5.1k. |
| PDO selection | **Resistor-strapped**, not I2C-configured. ADCIN1 = GND (0) → Vmin 5 V; ADCIN2 = LDO_3V3 (7) → **Vmax 20 V**; ADCIN3 = 100k/5.1k (decoded 1) and ADCIN4 = LDO_3V3 (7) → **1.5 A operating / 5 A maximum**; ADCIN1/2 = 0/7 → **I2C target 0x20, AlwaysEnableSink (dead-battery)** |
| Result | The sink takes a contract in the 5-20 V window, so with a 20 V-capable charger VSYS is about 20 V. Straps have no "preferred voltage". |
| Firmware access | I2C target at **0x20** on the on-board bus. Design intent: "Firmware must read the actual contract before enabling LED loads", and "may re-request 12 V". **I have not verified that the TPS25730 host interface allows a re-request.** Treat it as read-only until checked against TI's TPS25730 technical reference. TI PD controllers of this family usually use a register address followed by a byte-count prefix in reads *(datasheet family convention; verify)*. |
| Not available | nSINK_EN and CAP_MIS are unconnected and boxed in under U23 (no land); PLUG_EVENT, PLUG_FLIP and DBG_ACC are open |
| USB data | D+/D- straight to the C6 native USB through a TPD2EUSB30A; both receptacle orientations are joined |

### 6b. Rails and measurement points

| Rail | Source | Nominal | Feeds | Land(s) |
| --- | --- | --- | --- | --- |
| VBUS | connector | 5-21 V | TPS25730 | TP21, TP22 (2.5 mm) |
| VSYS | TPS25730 PPHV | contract voltage | U1, AP63205 | TP31 |
| +PLED | U1 + 10 mΩ shunt | 5.0 / 11.9 V | ports | TP5 (EOL "5V0_SENSE", but it is the LED rail) |
| LED0_RAIL / LED1_RAIL | eFuse outputs | +PLED or 0 | ports | TP9/TP25, TP10/TP26 |
| +5V (P5V) | AP63205 fixed 5 V, EN = VIN | 5 V ± 5 %. **With a 5 V-only source it is below 5 V (dropout)** [rec: expect it]. | TLV62569, data shifters | TP32 |
| +3V3 | TLV62569: 0.6 V x (1 + 45.3k/10k) = 3.32 V | 3.20-3.44 V | ESP, INA226s, AW9523B, PD VIN_3V3, TMP117, Qwiic switch | TP6 |
| +3V3A (labelled +3V0A) | 600 Ω ferrite + TPS7A2030 LDO | **3.0 V** ± 1.5 % | IMU, baro, compass, mic LDO, **on-board I2C pull-ups** | TP48 |
| +1V8_MIC | TLV70018 | 1.8 V | T5848 | no land |
| QWIIC_3V3 | TPS2552-1 (ILIM 28.7k: 825 / 902 / 989 mA) + 50 mΩ shunt | 3.3 V when IO8 is low | Qwiic pin 2, Qwiic SDA/SCL 2k pull-ups | TP29 |

Firmware can read: the PD contract and status (0x20), +PLED voltage and current (0x45), per-port current and pre-eFuse voltage (0x40/0x41), Qwiic port voltage and current (0x4F), and board temperature (0x48). Firmware can control: the LED rail setpoint (IO15), the port ENs (AW9523B P1_0/P1_1), the Qwiic port (IO8), and possibly the PD re-request (unverified).

Qwiic bus (IO2/IO3): only external targets. Its pull-ups are powered from the switched port rail. Design: "firmware keeps IO2/IO3 as inputs without internal pull-ups until it has turned the port on". Bring-up order: configure I2C0 pins, then IO8 low.

---

## 7. Recommended bring-up order **[rec]**

Use a current-limited supply. A USB-C PD bench source or trigger board is best. A plain 5 V USB supply gives VSYS = 5 V (contract floor) and is the gentlest first power-up.

1. **Unpowered checks.**
   - Resistance to GND on VBUS (TP21), VSYS (TP31), +PLED (TP5), +5V (TP32), +3V3 (TP6) and +3V3A (TP48): no shorts.
   - On any rev-1 board still carrying buttons: **depopulate them or bodge them first (§9.4)**. Otherwise EN is stuck at 0 V.
   - Check whether **R105** is fitted (§0.2).
2. **5 V USB source, current limit about 300 mA.** Measure:
   - VBUS ≈ 5 V and VSYS ≈ 5 V (TP31);
   - +5V slightly below 5 V (dropout);
   - +3V3 3.20-3.44 V (TP6);
   - +3V0A 3.0 V (TP48);
   - +PLED ≈ 5.0 V (TP5): U1 always runs;
   - TP46 `pled_pg` high;
   - LED0/1_RAIL ≈ 0 V (eFuses off by pull-down);
   - QWIIC_3V3 (TP29) 0 V;
   - TP45 EXP_RESET_N low, TP41 QWIIC_EN_N high, TP47 PLED_SEL_12V low.

   Both indicators should glow dimly.
3. **MCU.**
   - Connect over native USB (USB-Serial-JTAG) or UART0 TP19/TP20 at 115200 to see the ROM log.
   - Rev 1 with buttons removed: USB enumerates (bench-confirmed 12-22). If it does not, check EN (TP15) is about 3.3 V.
   - Flash via native USB; if that fails, hold TP16 low and pulse TP15 to GND for download mode.
   - Flash a minimal app: toggle IO10/IO11 (lights-out = high), read IO9/IO22/IO23 (expect 1 when released).
4. **On-board I2C scan** (IO6/IO7, 100 kHz). First without IO5 high: 9 devices, no 0x5A. Then IO5 high: 10 devices, **0x20 0x30 0x40 0x41 0x45 0x46 0x48 0x4F 0x5A 0x68**. Read the ID registers (§4). Read the PD status and contract at 0x20.
5. **Monitors idle.** Program the INA226 CALs. Rail INA 0x45 bus ≈ 5.0 V with near-zero current. Channel INAs bus ≈ 5.0 V, current ≈ 0. TMP117 ≈ ambient.
6. **Expander.** Run the init sequence of §3a. Read 00H: bits 4/5 = 0 (PG low because the channels are off); bits 6/7 = 1.
7. **LED rail at low current, 5 V.**
   - Enable ch0 (P1_0 high) with no load: LED0_RAIL (TP9/TP25) rises over about 25 ms. `led0_fault` (TP7) goes high once the output passes 4.04 V.
   - Repeat for ch1.
   - Disable both.
   - Then a short strip (≤ 10 pixels) on port 0: RMT on IO0, data at TP39 should swing 0-5 V. Watch INA 0x40 and 0x45.
8. **Fault test, ch0.** Either use an electronic load above 2.2 A at the port, or short through a resistor sized for about 3 A. Expect `led0_fault` low, the latched state, and INTN on IO4. Clear by toggling P1_0. Confirm the load stays off until retry.
9. **12 V mode.**
   - Use a source with ≥ 15 V PDOs, both ENs off.
   - IO15 high: +PLED → about 11.9 V on INA 0x45 and TP5; check the compensation for stability and ringing on a scope.
   - Enable the ports one at a time with **12 V strips only**.
   - IO15 low again before reconnecting 5 V strips.
10. **Load ramp.** Step strip load while logging INA 0x45 bus voltage, the PD contract and TMP117. Stop at the contract budget (§2) or about 1.6 A per port.
11. **Qwiic.** Set up HP I2C0 on IO2/IO3 (no internal pulls), drive IO8 low. QWIIC_3V3 (TP29) ≈ 3.3 V and INA 0x4F reads the port current. Scan the Qwiic bus with a known add-on. Then test current limit and latch (about 0.9 A), with P0_6 low and retry via IO8.
12. **Sensors.** IMU INT1 on IO21 (configure push-pull), baro, compass, mic I2S capture.

### Test lands (`docs/test-lands.md`; all bottom side, bare ENIG, board coordinates from the top)

| TP | Net | x, y (mm) | Ø (mm) |
| --- | --- | --- | --- |
| TP1-4 | GND | (48.00 / 50.54 / 53.08 / 55.62, 48.00) | 1.6 |
| TP5 | +PLED | 48.00, 45.46 | 1.6 |
| TP6 | +3V3 | 50.54, 45.46 | 1.6 |
| TP7 | ch0_fault_n | 53.08, 45.46 | 1.6 |
| TP8 | ch1_fault_n | 55.62, 45.46 | 1.6 |
| TP9 | LED0_RAIL | 48.00, 42.92 | 1.6 |
| TP10 | LED1_RAIL | 50.54, 42.92 | 1.6 |
| TP11 | ch0_data (MCU side) | 53.08, 42.92 | 1.6 |
| TP12 | ch1_data | 55.62, 42.92 | 1.6 |
| TP13 | I2C_SDA | 48.00, 40.38 | 1.6 |
| TP14 | I2C_SCL | 50.54, 40.38 | 1.6 |
| TP15 | EN | 53.08, 40.38 | 1.6 |
| TP16 | IO9 boot | 55.62, 40.38 | 1.6 |
| TP17 | IO22 | 48.00, 37.84 | 1.6 |
| TP18 | IO23 | 50.54, 37.84 | 1.6 |
| TP19 | UART TXD | 53.08, 37.84 | 1.6 |
| TP20 | UART RXD | 55.62, 37.84 | 1.6 |
| TP21, TP22 | VBUS | 11.19, 28.80; 5.78, 19.04 | 2.5 |
| TP23, TP24 | GND | 5.25, 39.00; 2.33, 18.72 | 2.5 |
| TP25 | LED0_RAIL | 64.60, 12.92 | 2.5 |
| TP26 | LED1_RAIL | 64.60, 31.92 | 2.5 |
| TP27, TP28 | GND | 64.60, 23.08; 64.60, 42.08 | 2.5 |
| TP29 | QWIIC_3V3 | 8.60, 6.20 | 2.5 |
| TP30 | GND | 8.50, 16.01 | 2.5 |
| TP31 | VSYS | 20.40, 20.00 | 2.5 |
| TP32 | +5V | 29.85, 24.55 | 2.5 |
| TP33 | CC1 | 3.10, 35.45 | 1.6 |
| TP34 | CC2 | 8.38, 25.25 | 1.6 |
| TP35 | USB_DP | 8.28, 29.57 | 1.6 |
| TP36 | USB_DN | 10.60, 31.94 | 1.6 |
| TP37 | QWIIC_SDA | 9.40, 10.76 | 1.6 |
| TP38 | QWIIC_SCL | 6.50, 9.50 | 1.6 |
| TP39 | LED0 data out | 64.60, 18.00 | 1.6 |
| TP40 | LED1 data out | 64.60, 37.00 | 1.6 |
| TP41 | QWIIC_EN_N | 15.10, 3.92 | 1.6 |
| TP42 | QWIIC_FAULT_N | 15.98, 6.37 | 1.6 |
| TP43 | QWIIC_ALERT_N | 13.24, 6.41 | 1.6 |
| TP44 | EXP_INT_N | 19.98, 31.45 | 1.6 |
| TP45 | EXP_RESET_N | 11.74, 41.99 | 1.6 |
| TP46 | pled_pg | 39.74, 9.91 | 1.6 |
| TP47 | PLED_SEL_12V | 42.57, 16.95 | 1.6 |
| TP48 | +3V0A | 32.57, 49.50 | 1.6 |
| TP49 | led0_en | 26.21, 29.37 | 1.6 |
| TP50 | led1_en | 43.76, 38.23 | 1.6 |

Not accessible: TPS25730 nSINK_EN/CAP_MIS, the status LEDs, the mic, IMU INT and +1V8_MIC. EOL sense pads are for ≥ 100 kΩ inputs only, never loads.

The EOL grid position is inconsistent across sources:

| Source | EOL grid position |
| --- | --- |
| `docs/test-lands.md` | x 48-55.6, y 37.8-48 |
| `docs/power-routing/01` (source project; live board) | about (51.8, 42.9) |
| `src/test/eol_pads.ato` comment and README | centre (45, 13.5) |

The first two agree with each other; the ato comment and README are stale. Confirm on the board, under LED port 1.

---

## 8. Known gaps and cautions

- **Partly confirmed on hardware.** §0.1 and §0.3 have been observed. Confirm the bench board is the 7f468c1 build (§0).
- **Button wiring** (§9): **confirmed** permanent short on EN (and by identical wiring IO9, IO22, IO23) on rev 1. It is fixed at HEAD by `2f853b5`, which is not on the ordered board. The splanc (non-mini) project has the same bug.
- **R105 not populated** on rev 1 (TPS25730 nFAULT_IN pull-up), §0.2.
- **README and docs header**: "Engineering design, not released for manufacture". `main.ato`: "converter compensation, inrush, thermal/current margins and EMI/ESD still need bench validation". TPS552882 compensation is "preliminary … must be bench-validated at BOTH setpoints".
- **Manufacturing checks at 7f468c1:**
  - Manufacturing rules pass (copper-balance note).
  - Physics rules pass.
  - Design rules show "1 unresolved": body overhang of the DEGSON headers and USB1 (2.7-2.8 mm) and an IPC-clearance check not evaluated for nets without voltage bounds.
  - `docs/routing-status.md` (source project, not checked in here): "overall verdict unresolved (not board sign-off)". `docs/power-routing/01` (11-18) lists 30 open connections and thin power copper (shunt → eFuse necks < 0.3 mm). Whether the ordered layout fixed these is not documented. **[rec]** Watch eFuse and shunt temperature at 2 A.
- **PD re-request at 12 V**: a design claim; the TPS25730 host-interface capability is unverified (§6a).
- **LP I2C** on the on-board bus depends on ESP-IDF support (fallback in §1).
- **Unverified assumption (design doc)**: IO2/IO3 internal pull-ups at reset. **[rec]** Disable them in firmware.
- **Qwiic port has no ESD protection** on SDA/SCL/3V3 (README). The Qwiic shunt comment says 125 mW, the BOM part is 250 mW: harmless.
- **No free GPIOs.** IO15 (strap) and IO8 (strap) double as outputs; keep their boot states in mind.
- **TPS552882 PG is not readable** by firmware, and the rail INA ALERT and TMP117 ALERT are unconnected: poll them.
- **Data line back-power** into unpowered strips (§2): a firmware rule only.
- **IMU INT1 has no pull** (§4).
- **Mic, IMU interrupt and status LEDs have no test lands.**
- **Simulation artefacts** (PD sink ground current) are design-model notes, not hardware facts.
- **Designators** in the README (CN1/CN2 as LED ports) contradict the BOM (CN1 = Qwiic, U2/U6 = DEGSON). Use net names.

---

## 9. SideButton wiring: EN, IO9, IO22 and IO23 shorted to GND on the ordered board (CONFIRMED on the bench)

### 9.1 Bench evidence

Source: Kevin's ato-agent conversation `conv_01MADGDGD6000CXTFQ0ERYN9E7`, 2026-12-21 23:59 to 2026-12-22 00:23 UTC.

| Time (UTC) | Finding |
| --- | --- |
| 12-21 23:51 | Board plugged in: both indicators dimly lit, and no USB device on the Mac. The USB cable was confirmed good. |
| 12-22 00:01 | **EN measured 0 V at TP15.** |
| 12-22 00:06 | **Continuity test on a TL3340: the outer legs 1 and 3 are shorted.** |
| 12-22 00:23 | **After the buttons were depopulated, the ESP32 serial port enumerates.** |

So on 7f468c1 boards, SW2 ties EN to GND permanently and the module never leaves reset. By the same wiring, SW1 ties IO9 low (download mode every boot), and SW3/SW4 tie IO22/IO23 low (always read "pressed"). Pressing any button does nothing, because pin 2 is unconnected.

### 9.2 Why: provenance of the error and of the fix

| Item | Detail |
| --- | --- |
| Ordered wiring (7f468c1, `src/mcu/mcu.ato` SideButton) | `switch.'1' ~ line`, `switch.'3' ~ gnd`, pin 2 unconnected. The comment reads "Switch closes pads 1-3; pad 2 unused". The part file `local_parts/splanc_mini_parts.ato` @7f468c1 says "Pads: 1-3 switch contacts (closes 1-3; 2 unused), 4/5 shell tabs" and cites E-Switch drawing P021301 rev B (verified in history). The 7f468c1 manufacturing check shows SW2 pad 2 on the isolated net `mcu.btn_reset.switch-2`. |
| Real part | E-Switch drawing P021301 rev B: the "CIRCUIT: SPST" schematic plus bottom view show **pins 1 and 3 as the wide outer legs, joined by the frame (one contact), and pin 2 as the narrow middle leg, the switched contact.** I rendered the copy in the project (`models/mechanical-coverage/sources/TL3340AF160QG.datasheet.pdf`); it shows the 1-3 bar. The LCSC symbol in the repo (`local_parts/symbols/TL3340AF160QG.sch.hl`) also draws 1 and 3 joined (per Kevin's agent). |
| Footprint | Correct. Pads 1/3 are the outer lands at x = ±1.225 mm and pad 2 is the middle 0.6 mm land (`local_parts/build_footprints.py`, about lines 172-197). Only the pin-function note was wrong. |
| Origin of the wrong note | The v1 footprint notes (`FOOTPRINT_NOTES.md`, fughilli/splanc PR #167). The 2026-11-18 import `8d34c93` brought it in, and it was then copied into the part docstring and SideButton. The v1 Mini part file (fughilli/splanc branch splanc-mini, `E_Switch_TL3340AF160QG.ato`: "Pin 2 is unused…", same 1→signal / 3→GND wiring, as reported by the firmware session) carries the same error. It is **not independent evidence**; the v1 boards presumably share the bug. |
| Fix at HEAD | `2f853b5380a5…`, 2026-12-22 00:17:53 UTC, author `pepper <pepper@atopile.io>`, message "snapshot" (auto-commit; the rationale is in the conversation above). Line goes to pad 2; GND goes to pads 1/3/4/5. It adds an internal `.'1' ~ .'3'` join in the part and a build check (`local_parts/part_checks.py`) that fails if a net is wired across 1-3. `4d43691` (00:17:37) temporarily disabled the join to prove the check catches the old wiring. Kevin's agent also re-landed the four button traces on pad 2 (`scripts/reland_side_buttons.py`) and added agent rules in `AGENTS.md`. |
| Other projects | The **splanc** (non-mini) project has the same wiring in `src/io/io.ato`, still unfixed as of 12-22 00:23. |

### 9.3 Per-net check on any further rev-1 board (unpowered)

Nets and GPIOs confirmed against 7f468c1.

| Switch | Net | GPIO | Land | Expect on rev 1 with the switch fitted | Expect after rework |
| --- | --- | --- | --- | --- | --- |
| SW2 (34, 3.5) | `reset_n` (EN) | EN, module pin 3 | TP15 | < 1 Ω to GND; 0 V powered | kΩ or more unpowered (10k to the +3V3 rail plus 100 nF); about 3.3 V powered |
| SW1 (42, 3.5) | `boot_n` | IO9 (strap) | TP16 | < 1 Ω | about 3.3 V powered |
| SW3 (50, 3.5) | `user1_n` | IO22 | TP17 | < 1 Ω | about 3.3 V |
| SW4 (58, 3.5) | `user2_n` | IO23 | TP18 | < 1 Ω | about 3.3 V |

GND is TP1-TP4; +3V3 is TP6.

### 9.4 Rework for rev-1 (7f468c1) boards

| Option | How | Gains | Loses |
| --- | --- | --- | --- |
| **A. Depopulate** (done on Kevin's first board) | Remove SW2 and SW1 at minimum. Also remove SW3/SW4, or leave them and ignore IO22/IO23 in firmware. | Board boots and enumerates. | Physical reset, boot and user buttons. **Reset:** briefly short TP15 (EN) to GND. **Download mode:** hold TP16 (boot_n) to GND across that reset. Over native USB, esptool / idf.py can usually enter the bootloader by itself (USB-Serial-JTAG). User-button features cannot be tested. |
| B. Restore working buttons | Per switch: clip or lift **leg 1**, solder legs **3, 4, 5** (common contact and shell to GND), and run a short wire from **leg 2** to the now-empty **pad 1** (the signal). Pressing then closes the signal to GND. | Full button function; equivalent to HEAD's wiring. | Fiddly hand work at 0.65 mm leg pitch, per switch. |
| (Not recommended) cut the pin-3 land only | Signal stays on 1/3, pin 2 open. | Boots. | The button still does nothing; nothing gained over A. |

Firmware consequences on a depopulated board:

- Treat IO22/IO23 as absent.
- Do not rely on BOOT for recovery: keep a USB-JTAG or TP16 path.
- **[rec]** Add a firmware-side "enter download" command, e.g. `esp_restart` into ROM download via the USB-Serial-JTAG reset or a console command, so the board can be recovered without touching TP16.

New boards built from HEAD (with `2f853b5`) need none of this.

---

## Appendix A: the 2026-11-18 circuit (only if the bench board is older than 7f468c1)

From `git show 8d34c93:src/...`:

| Item | 2026-11-18 circuit |
| --- | --- |
| I/O expander | none |
| eFuse EN | IO2 = LED0 EN, IO4 = LED1 EN (active high, 100k pull-downs) |
| Fault lines | IO3 = LED0 fault, IO5 = LED1 fault (open drain, 10k pull-ups, low = fault/off) |
| Qwiic | No switch, no INA226 0x4F, no TMP117. The Qwiic port is on the **main** I2C bus (IO6/IO7) with 3V3 unswitched. IO8 is the download strap only. |
| eFuse part | TPS259474**A** (auto-retry, tRST about 110 ms) instead of L |
| Unchanged | ch1 INA A0 was tied to 3V3A instead of 3V3 (still 0x41). Rails, converter, IO15 select, sensors, USB, buttons (same 1→signal / 3→GND wiring) and indicators are as above. |
| I2C map | 0x20, 0x30, 0x40, 0x41, 0x45, 0x46, 0x68 |
