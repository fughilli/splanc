# Seeed XIAO ESP32-C6: RF switch, antenna and reserved pins

One C6 firmware image runs on every ESP32-C6 board. Most of them (the SuperMini,
the DevKitC) leave every GPIO to us. The **Seeed Studio XIAO ESP32-C6** does not:
two of its GPIOs drive an on-board RF switch. This page covers what the firmware does
about that. The code is in `firmware/player_app/board_profile.h`.

## The hardware

Sources: the Seeed schematic `XIAO_ESP32_C6_v1.0_SCH_260114.pdf` (sheet 4), the
[getting-started wiki](https://wiki.seeedstudio.com/xiao_esp32c6_getting_started/) and
Espressif's Arduino variant `variants/XIAO_ESP32C6` (`WIFI_ENABLE`, `WIFI_ANT_CONFIG`).

- **GPIO3: RF switch power.** It drives the gate of the P-FET (Q3, LP0404N3T5G) that
  feeds the FM8625H switch's VDD. A 10 kΩ pull-up (R21) holds the gate high. The
  pull-down position (R22) is not fitted. **Undriven, the switch is unpowered.** Drive
  it LOW to power the switch.
- **GPIO14: antenna select.** It drives the switch's VCTL, with a 5.1 kΩ pull-down
  (R24). LOW = RF1 = the ceramic chip antenna (ANT1). HIGH = RF2 = the U.FL connector
  (ANT2).
- Neither pin is on the header. The header pins D0..D10 are GPIO 0, 1, 2, 21, 22, 23,
  16, 17, 19, 20 and 18.

Seeed's Arduino core drives both pins LOW at start-up. Our firmware is not built on
that variant, so before this change nothing drove GPIO3. Every XIAO ran its radio
through an unpowered switch.

Worse, LED channel 1 defaulted to GPIO14. Its data line was the antenna select. And
the TTP223 touch driver defaulted to GPIO3, the switch power. On rig-4 (two XIAOs),
the lamp_power test's simulated touch on GPIO3 cold-booted one board and could not
move the pin on the other (PR #871 moved the test to GPIO2).

## What the firmware does

**Which board.** NVS `board` holds the choice: absent means auto, 0 = generic,
1 = XIAO. The console sets it with `BOARD XIAO|GENERIC|AUTO`, effective at the next
boot. Auto reads the XIAO's two board pulls at the start of `setup()`:

- GPIO3 with the internal pull-down still reads HIGH, because the 10 kΩ pull-up wins
  (about 2.7 V).
- GPIO14 with the internal pull-up still reads LOW, because the 5.1 kΩ pull-down wins
  (about 0.3 V).

A bare pin follows the internal pull, so a generic board reads LOW / HIGH. Each probe
takes three samples, and all six must agree before the board counts as a XIAO.
Wiring something to one of those pins that happens to mimic both pulls is the only
false positive. `BOARD GENERIC` overrides auto-detect if that ever happens.

**On a XIAO** the firmware does five things:

1. **Drives the switch first thing in `setup()`**, long before the radio starts. It
   writes the antenna level on GPIO14, then pulls GPIO3 LOW. Both are push-pull
   outputs, and each level is written before its output is enabled, so the switch is
   never left floating.
2. **Reserves GPIO3 and GPIO14:**
   - As LED pins, `set_hardware_config` refuses them with "gpio reserved by the board
     (antenna switch)". A persisted LED pin that is reserved moves to the board's
     default at boot.
   - As driver pins, `gpio_read` and `gpio_mode` refuse them. `driver_state.last_poll`
     reads `gpio_reserved` and nothing is published. The pin numbers are values the
     VM computes, so a submit cannot check them up front.
   - As sensor I²C pins, the sensor bus stays off with "pin reserved by the board".
3. **Moves LED channel 1 to GPIO21** (D3). Channel 0 stays on GPIO20 (D9).
4. **Installs its own board descriptor** (`board_caps_xiao.textproto`). It leaves out
   3 and 14, so the app's pin pickers never offer them. The touch-sensor form then
   suggests GPIO 2 (D2).
5. **Reports the antenna** in `hardware_config_state.rf_antenna` and accepts
   `set_hardware_config.rf_antenna`.

**Antenna.** NVS `rf_ant` holds it: 1 = on-board, 2 = external. Absent means
on-board, the board's own default. It can be set three ways:

- **Console:** `BOARD ANTENNA ONBOARD|EXTERNAL` applies at once and is persisted.
  `BOARD STATUS` prints the board, the switch state and both pin levels.
  `BOARD RFSW ON|OFF` unpowers the switch for an A/B measurement. That one is not
  persisted.
- **App:** Hardware Setup › Antenna applies at once and is persisted. It is on
  probation: unless another client message arrives within 30 s, the previous antenna
  comes back. An antenna with nothing connected therefore can't strand a lamp off
  Wi-Fi. The app confirms by asking for the config again.
- **HITL catalog:** a unit's env `HITL_DUT_ANTENNA[_N]=onboard|external`. The harness
  writes it to the DUT console before provisioning (`provision.apply_antenna_marker`).
  The mesh bench's conducted DUTs are on `external`
  (`pi/hitl/reserve/catalog-meshbench.json`).

**Other boards:** nothing changes. The probe leaves GPIO3 and GPIO14 in their reset
state, and the console answers `no antenna switch`.

## HITL

rig-4's two units (`c6-86ff9c`, `c6-877188`) are XIAOs. They are auto-discovered from
the fleet catalog, whose `chip_overrides` can only change a unit's type and name
prefix, not its env. The firmware's auto-detect identifies them, and the board-caps
check picks the expected descriptor by the board name the device reports.
`//pi/hitl/harness:rf_antenna` measures the switch states on one unit: the rig AP's
station dump (signal, tx/rx bitrate) and wss goodput, per state.
