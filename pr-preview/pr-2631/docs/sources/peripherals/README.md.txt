# The splanc peripheral registry

Known add-on modules, each with a **reference driver**: a driver-VM program (`void poll()` +
`export`s, `docs/design/sensor-core.md` §8) that a lamp runs to turn the module into uniforms and
triggers. Today that means Qwiic / I2C modules; drivers can't reach USB devices yet
([#1998](https://github.com/fughilli/splanc/issues/1998)).

Before writing a driver for someone's module, the agent checks here (`find_peripheral`). When it
writes a new one that works, it proposes it upstream as a new entry (CONTRIBUTING.md). A later
social-hub version of this registry will take submissions the same way.

```text
peripherals/
  README.md               this file: layout, manifest fields, conventions
  CONTRIBUTING.md         how an entry is proposed and reviewed
  gen_registry.py         peripheral.json + driver sources -> web/src/hardware/peripheralRegistry.gen.ts
  <id>/                   one directory per device; <id> = <vendor>.<name>
    peripheral.json       the manifest (below)
    driver.fx             the reference driver
    REGISTERS.md          the device's register map (when it has one)
    firmware/             the module's own firmware, when splanc ships it (+ BUILD.bazel)
    hardware/             design sources, gerbers, photos (for splanc-made modules)
```

The agent and the web app read the registry through the generated module
`web/src/hardware/peripheralRegistry.gen.ts`. Run `bazel run //peripherals:gen_registry` after
changing any entry; `//peripherals:registry_test` fails while that file is stale, and it
also compiles every entry's driver.

## `peripheral.json`

| field                       | meaning                                                                                                                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | `<vendor>.<name>`, the directory name                                                                                                                                                                                            |
| `name`, `vendor`, `summary` | for people and for search                                                                                                                                                                                                        |
| `bus`                       | `i2c` (Qwiic) or `usb`                                                                                                                                                                                                           |
| `connector`                 | `qwiic`, `stemma-qt`, `header`, `usb-c` …                                                                                                                                                                                        |
| `supply_v`                  | the supply the module expects                                                                                                                                                                                                    |
| `i2c.addresses`             | every 7-bit address it can answer on                                                                                                                                                                                             |
| `i2c.default_address`       | the address as shipped                                                                                                                                                                                                           |
| `i2c.identify`              | how to tell it apart from other parts at those addresses: `{reg, width, value}` = read `width` bytes (1 or 2, big-endian) at `reg` and expect `value`. Omit when the part has no ID register; then the agent asks the user       |
| `usb.vid`, `usb.pid`        | (USB entries) the descriptor IDs                                                                                                                                                                                                 |
| `driver.source`             | the reference driver, relative to the entry                                                                                                                                                                                      |
| `driver.poll_interval_ms`   | the interval to deploy it with                                                                                                                                                                                                   |
| `driver.config`             | the driver's settings: each key is a `cfg_<name>()` function in the source (below); `from: "address"` means the module's I2C address                                                                                             |
| `driver.exports`            | what the driver publishes (name, `float`/`vecN`/`trigger`, doc)                                                                                                                                                                  |
| `firmware`                  | for modules with their own MCU that splanc programs: `mcu`, `version`, `source`, `bazel_target`, `image`, and `flash` (`method`: `updi`; the flasher `driver`; the chip `signature`; `page_bytes`; where the pads are; warnings) |
| `hardware`                  | `revision`, `source` (where the design lives), `files`                                                                                                                                                                           |
| `status`                    | `untested` → `bench-tested` → `verified` (tested on a lamp by a maintainer)                                                                                                                                                      |

## Driver settings: `cfg_*` functions

A reference driver keeps every setting in a one-line function that returns a literal:

```c
int cfg_addr() { return 48; }  // 0x30
```

The agent's `deploy_peripheral_driver` replaces the literal from `driver.config` (the user's
jumper-selected address, a pin) and deploys the result. The program stays a valid driver
with its defaults, so `//peripherals:registry_test` compiles it as written.

## Flashing a module's firmware from the lamp (UPDI)

Modules with a tinyAVR on board (splanc.touch) are programmed **from the lamp itself**, with
no programmer: the lamp runs `firmware/sensor/drivers/updi_flash.fx`, a driver-VM program
that speaks UPDI through the driver UART.

1. Wire the module's UPDI pad to a free GPIO on the lamp (for the P4 dev kit, header GPIO 22),
   and its 3V3 and GND to the lamp's. One wire is enough: the lamp drives the pin
   open-drain and the UPDI pin's pull-up idles it.
2. The agent's `flash_peripheral` uploads the image as the **driver blob** (`driver_blob`
   messages, 4 KB stop-and-wait chunks, up to 16 KB), loads the flasher with the pin and the
   expected signature filled in, and follows its `updi_phase` / `updi_progress` exports:
   link, programming mode, signature check, chip erase, write, verify, release.
3. It removes the flasher. The module now runs its firmware; deploy its driver.

The intrinsics behind this (`uart_*`, `blob_*`, `i2c_present`) and the flasher drivers are
documented in `docs/design/sensor-core.md` §8.3.

The host allows only pins with no other duty (on the P4 dev kit: the 40-pin header's
RECOMMENDED GPIOs 2, 3, 5, 20–23, 26, 27, 32, 33, 46–48; never the I2C, Ethernet, C6 or
console pins).
