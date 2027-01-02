# splanc.touch: I2C register map (firmware v1.1)

An ATtiny1616 measures one self-capacitance electrode (PA4, the copper on the back face)
with its PTC and serves the result over I2C (TWI0, PB1 SDA / PB0 SCL, 100 or 400 kHz).

## Addressing

7-bit address **0x30 | A3..A0**. The four solder jumpers A3..A0 are read once at power-up
with internal pull-ups: an open jumper reads as 0, a bridged (soldered) one as 1. Range
0x30–0x3F, so up to 16 modules share a Qwiic bus.

**Soldering-free (v1.1): set the address by command.** Write the new address (0x30–0x3F) to
`NEW_ADDRESS` (0x14), then `0x3A` to `COMMAND`. The module saves it to EEPROM (read back and
checked) and answers on it from the next transaction on; it keeps it across power cycles and wins
over the jumpers (`STATUS` bit 5). `0x3B` to `COMMAND` forgets it: the module goes back to the
jumpers' address (`JUMPER_ADDRESS`, 0x15) at once. An address outside 0x30–0x3F is refused (nothing
changes). Commission one module at a time: two modules on the same address answer as one, and both
move. Then daisy-chain them. Only one module on the bus should keep its PU bridge (2.2 kΩ pull-ups)
closed. The splanc P4 dev kit already has 2.2 kΩ on its I2C pins, so on that board cut PU on every
module, or leave one closed (≈1.1 kΩ total) at 100 kHz.

## Transfers

The first byte written after the address is the **register pointer**. Further bytes in
the same write go to the pointer and the pointer after it, auto-incrementing. A read
returns registers from the pointer onwards, auto-incrementing. 16-bit registers are
**big-endian** (high byte at the lower address), so a driver-VM `i2c_read16(addr, reg)`
or `i2c_read16s(addr, reg)` reads them in one transaction. A read of an undefined
register returns 0x00. A write to a read-only register is ignored.

| reg     | name             | access               | reset     | meaning                                                                                                                                                                                                                                             |
| ------- | ---------------- | -------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0x00    | `WHO_AM_I`       | R                    | **0x7C**  | fixed: identifies a splanc.touch among other parts at 0x30–0x3F                                                                                                                                                                                     |
| 0x01    | `FW_VERSION`     | R                    | 0x10      | major in the high nibble, minor in the low (0x10 = v1.0)                                                                                                                                                                                            |
| 0x02    | `STATUS`         | R                    | –         | bit 0 `TOUCHED` (live, debounced); bit 1 `CALIBRATED`; bit 2 `CAL_ERROR`; bit 5 `ADDR_OVERRIDE` (the address was set by command, v1.1); bit 6 `SETTINGS_DEFAULT` (no valid EEPROM record); bit 7 `SETTINGS_SAVED` (the last save command succeeded) |
| 0x03    | `EVENTS`         | R, **clear on read** | 0         | latched since the last read of this register: bit 0 `TOUCH_DOWN`, bit 1 `RELEASE`, bit 2 `LONG_PRESS` (held ≥ `LONG_PRESS` × 50 ms)                                                                                                                 |
| 0x04    | `TAP_COUNT`      | R                    | 0         | touch-downs since power-up, wraps at 256. A host that polls slowly still counts every tap from the difference                                                                                                                                       |
| 0x05    | `ADDRESS`        | R                    | –         | the 7-bit address the module answers on (the override, else the jumpers')                                                                                                                                                                           |
| 0x06–07 | `DELTA`          | R                    | –         | i16: signal minus reference, PTC counts (touch is positive)                                                                                                                                                                                         |
| 0x08–09 | `SIGNAL`         | R                    | –         | u16: the oversampled measurement                                                                                                                                                                                                                    |
| 0x0A–0B | `REFERENCE`      | R                    | –         | u16: the tracked no-touch baseline                                                                                                                                                                                                                  |
| 0x0C    | `PTC_STATE`      | R                    | –         | the PTC library's state-machine byte (0x04 no touch, 0x40 touch, 0x00 calibrating …)                                                                                                                                                                |
| 0x0D    | `UPTIME_S`       | R                    | –         | seconds since power-up, wraps at 256 (a reset detector for the host)                                                                                                                                                                                |
| 0x10    | `TH_IN`          | RW, saved            | 20        | touch-in threshold, counts of `DELTA`                                                                                                                                                                                                               |
| 0x11    | `TH_OUT`         | RW, saved            | 10        | touch-out (release) threshold, counts; keep it below `TH_IN`                                                                                                                                                                                        |
| 0x12    | `GAIN`           | RW, saved            | 0x04      | high nibble: analog gain 0–5 (1×–32×); low nibble: digital gain / oversampling 0–6 (1×–64×)                                                                                                                                                         |
| 0x13    | `LONG_PRESS`     | RW, saved            | 20        | long-press time in 50 ms units (20 = 1 s); 0 disables `LONG_PRESS`                                                                                                                                                                                  |
| 0x14    | `NEW_ADDRESS`    | RW                   | `ADDRESS` | v1.1: the address `0x3A` moves to (0x30–0x3F)                                                                                                                                                                                                       |
| 0x15    | `JUMPER_ADDRESS` | R                    | –         | v1.1: the address the A3..A0 jumpers select                                                                                                                                                                                                         |
| 0x16    | `CAL_ERRORS`     | R                    | 0         | v1.1: calibration errors since power-up, wraps. A failed calibration (a hand or a probe on the board while it starts, a module plugged in mid-handling) sets `STATUS.CAL_ERROR` and is retried every second until it succeeds                       |
| 0x1F    | `COMMAND`        | W                    | –         | `0xA5` save `0x10–0x13` to EEPROM; `0x5A` restore defaults (not saved until `0xA5`); `0xC1` recalibrate; `0xB0` reset the MCU; v1.1: `0x3A` move to `NEW_ADDRESS` (saved); `0x3B` back to the jumpers' address                                      |

Settings written to 0x10–0x13 apply at once and are lost at power-down unless a `0xA5`
command saves them. Out-of-range values are clamped (gains) or ignored (`TH_OUT ≥ TH_IN`).

## Identification

Read `WHO_AM_I` (0x00). **0x7C** together with an address in 0x30–0x3F is a splanc.touch.
`FW_VERSION` (0x01) tells the host which registers to expect. Later firmware keeps every
register above at its address and meaning and adds new ones only after 0x0D or 0x16.

## Programming

UPDI on PA0, the dedicated UPDI pad. The fuses stay at factory defaults (`SYSCFG0.RSTPINCFG
= UPDI`). **The firmware never reconfigures PA0.** A board whose PA0 became GPIO or RESET
needs a 12 V UPDI pulse, and this board has no way to apply one. See `peripheral.json` for
the flasher.

## Bootloader (firmware 1.1 end-of-line image)

The end-of-line image puts a 1 KB I2C bootloader in the ATtiny1616's BOOT section
(`FUSE.BOOTEND = 4`, set once over UPDI with the image) and the app after it, at 0x0400.
Code in BOOT may rewrite the app but never itself, so a field update can't brick the
module. Updates then go over the module's own Qwiic connection: the agent's
`update_peripheral` (driver `firmware/sensor/drivers/i2c_dfu.fx`).

**Getting in.** `COMMAND` (0x1F) = `0xB1` in the app sets a flag in EEPROM and resets; the
bootloader stays when it finds it. It also stays when an update was started and never
finished (the EEPROM app state), or when there is no app. Otherwise it starts the app at
once. It answers on the module's own address (the commissioned override, else the jumpers).

| reg     | name         | access | meaning                                                                                                                                                                                                   |
| ------- | ------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0x00    | `WHO_AM_I`   | R      | **0x7D** (the app's is 0x7C)                                                                                                                                                                              |
| 0x01    | `BL_VERSION` | R      | 0x10                                                                                                                                                                                                      |
| 0x02    | `STATUS`     | R      | bit 0 an app is present and valid; bit 1 entered on request; bit 2 the last command failed                                                                                                                |
| 0x04–05 | `ADDR`       | RW     | flash byte address of the page, big-endian; page-aligned, 0x0400–0x3FC0. Writing either byte empties the page buffer and rewinds `DATA` reads                                                             |
| 0x06    | `DATA`       | RW     | write: the next byte of the 64 B page buffer; read: the next flash byte from `ADDR`. The register pointer stays on `DATA`, so a multi-byte read or write streams                                          |
| 0x07    | `FILL`       | R      | bytes in the page buffer                                                                                                                                                                                  |
| 0x08    | `COMMAND`    | W      | `0x57` ('W') erase + write the page at `ADDR` from the full buffer (marks the app incomplete until BOOT); `0x42` ('B') mark the app valid and start it; `0x41` ('A') leave without changing the app state |
| 0x09    | `RESULT`     | R      | the last command: 0 ok, 1 bad address, 2 buffer not full, 3 write failed / read-back differs                                                                                                              |

**EEPROM layout** (`firmware/eeprom_layout.h`): settings at 0x00, the address record at
0x10, the app state at 0xF0 (0x00 = an update is incomplete), the bootloader request at 0xF1.
