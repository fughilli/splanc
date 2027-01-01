# Sensors over Qwiic and I2C

Qwiic is a small four-wire plug for sensor modules. The same plug is also sold as STEMMA QT.
The signals are ordinary I2C, so any I2C module works, with or without the plug.

You can put several modules on one cable. Each has an **address**, a number that must be
different for each module.

```{mermaid}
flowchart LR
    c["Controller"] -- "3.3 V · GND<br/>SDA · SCL" --> a["Module<br/>address 0x30"] --> b["Module<br/>address 0x31"]
```

## From the plug to the first value

You need firmware 1.19.5 and an AI agent connected to your piece
({doc}`how to set one up <../subsystems/agent>`). This example uses our touch module,
splanc.touch. In brackets is the tool that the agent uses.

1. **Connect** the module to 3.3 V, GND, SDA and SCL. {doc}`overview` lists the pins.
2. **Look for it:** _"What is on the sensor bus?"_ (`scan_i2c`). The answer lists addresses and
   the parts that usually use them. splanc.touch is at `0x30`.
3. **Identify it:** _"Is that a module you know?"_ (`find_peripheral`). The agent reads the ID
   register and compares it with the {doc}`registry <../peripherals/README>`.
4. **Start its driver:** _"Start its driver."_ (`deploy_peripheral_driver`)
5. **See the value:** _"Show me the driver's values while I touch the pad."_ (`driver_state`).
   `touch_down` changes from 0 to 1.

A module that isn't in the registry needs a new driver.
{ref}`The agent can write it from the datasheet <agent-new-module>`, and then step 5 is the
same.

## Use the value

**In an effect**, declare a uniform with the same name:

```{literalinclude} ../docs/examples/touch_hue.fx
:language: cpp
:start-at: uniform trigger
:end-before: state float
```

**To switch the lamp:** _"Let a tap turn the lamp on and off."_ (`wire_trigger`). This works
with any effect.

## Sensors that need no driver

The firmware reads these by itself. Plug them in before the piece starts, because it looks for
them only once.

| Part                          | Address        | What effects get                                                          |
| ----------------------------- | -------------- | ------------------------------------------------------------------------- |
| MPU-6050 family motion sensor | `0x68`, `0x69` | `imu_gravity`, `imu_quat`, `imu_gyro`, `imu_shake`, `imu_tap` and more    |
| DS3231 clock                  | `0x68`         | The time of day after a power cut, for schedules and the `clock` uniforms |
| PCF8563 clock                 | `0x51`         | The same                                                                  |
| RV-3028 clock                 | `0x52`         | The same                                                                  |

The motion sensor code was tested with a simulated sensor on real controllers. Our test rigs
have no physical motion sensor.
[`imu_tilt.fx`](https://github.com/fughilli/splanc/blob/main/agent/skill/examples/imu_tilt.fx)
is a ready-made effect to try: it fills the piece with light that stays level when you tilt it.

(hardware-troubleshooting)=

## When it doesn't work

| Problem                                    | Check                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| The scan finds nothing                     | Are SDA and SCL swapped? Does the module get 3.3 V? Is ground connected?                                                  |
| The scan finds nothing, wiring is right    | Bare I2C chips need pull-up resistors on SDA and SCL. Most modules have them on board                                     |
| The module is at an unexpected address     | Many modules have solder jumpers for the address. Tell the agent the address from the scan                                |
| An address answers with nothing plugged in | On the ESP32-P4 board, the audio chip shares this bus                                                                     |
| Two modules, but only one address          | They share the same address. Change one with its jumper, or for splanc.touch with `set_peripheral_address`                |
| A motion sensor and a DS3231 clock clash   | Both use `0x68`. Set the motion sensor to `0x69`, or use another clock chip                                               |
| It works with a short cable only           | Several modules each add pull-ups, and long cables slow the signal. Keep the pull-ups on one module and shorten the cable |
| `bus_errors` in `driver_state` goes up     | A loose plug, or a driver that doesn't check `i2c_present`                                                                |
| The controller restarts                    | The module may draw too much current. Try it with a separate 3.3 V supply and connect the grounds                         |
| A value stays the same after unplugging    | The driver doesn't report a missing module. See {doc}`../drivers/line-by-line`                                            |
