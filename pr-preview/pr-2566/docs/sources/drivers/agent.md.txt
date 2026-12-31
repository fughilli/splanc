# Write a driver with an AI agent

You have a module, and you want your lights to react to it. An AI agent can find the module,
write its driver and connect it to an effect. You plug things in and describe what you want.

```{mermaid}
flowchart LR
    scan["Scan the bus"] --> known{"In the<br/>registry?"}
    known -- "yes" --> dep["Start its driver"]
    known -- "no" --> write["Write a driver<br/>from the datasheet"]
    write --> load["Load it on the piece"]
    dep --> look["Watch the values"]
    load --> look
    look -- "wrong" --> write
    look -- "right" --> use["Effect or<br/>on/off switch"]
```

## What you need

- A piece with firmware 1.19.5 or later, on an ESP32-C6 or ESP32-P4.
- An agent connected to it. {doc}`../subsystems/agent` has the one-line setup.
- The module, and its datasheet if it isn't in the {doc}`registry <../peripherals/README>`.

Everything on this page is in the current release.

## The tools

You talk to the agent in your own words. It uses these tools, and it helps to know their names
when you want something specific.

| Tool                       | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `scan_i2c`                 | Lists the addresses that answer, with the parts that often use them    |
| `find_peripheral`          | Searches the registry and checks the ID registers of connected modules |
| `deploy_peripheral_driver` | Starts the ready-made driver of a registry module                      |
| `deploy_driver`            | Compiles and starts a new driver                                       |
| `driver_state`             | Shows the live values, bus errors and the cost of a poll               |
| `remove_driver`            | Stops the driver                                                       |
| `wire_trigger`             | Makes a driver's event switch the lamp on and off                      |
| `deploy_effect`            | Starts an effect that uses the values                                  |
| `read_sensors`             | Shows the built-in motion sensor. It needs no driver                   |
| `flash_peripheral`         | Programs a module's own chip over UPDI                                 |
| `set_peripheral_address`   | Gives a module a new address                                           |
| `update_peripheral`        | Updates a module's firmware over the normal cable                      |

(agent-touch)=

## Example 1: splanc.touch, from a bare board to a touch lamp

This path uses our own {doc}`touch module <../modules/touch>`. If your module already has
firmware, start at step 3.

### 1. Build the module's firmware

In a copy of the repository:

```sh
bazel build -c opt //peripherals/splanc.touch/firmware:splanc_touch_eol
```

### 2. Program it from the lamp

Unplug the module's Qwiic cable. Connect its three round pads to the controller: **UPDI** to a
free pin (22 on the ESP32-P4 dev kit), **3V3** to 3.3 V and **GND** to ground. Then ask:

> Flash the splanc.touch on pin 22 with splanc_touch_eol.bin.

The agent calls `flash_peripheral` and shows the progress. The lamp checks the chip's signature
first and reads everything back at the end. {ref}`flash-from-a-driver` explains how this works.

Remove the three wires and plug in the Qwiic cable.

### 3. Give it an address

Skip this if you have only one module. Otherwise connect **one new module at a time**:

> Move the touch module from 0x30 to 0x31.

Two modules at the same address answer as one, and both would move.

### 4. Start the driver

> Find the touch module and start its driver. Show me the values while I touch it.

The agent uses `find_peripheral`, `deploy_peripheral_driver` and `driver_state`. `touch_down`
changes to 1 while you touch the pad.

Steps 2, 3 and 6 replace the running driver. Start it again after each of them.

### 5. Use it

> Let a tap turn the lamp on and off.

For more, use an effect. {doc}`../modules/recipes` has one for a single pad and one for two
pads, where pad A switches the lamp and pad B changes the color.

### 6. Update it later

```sh
bazel build -c opt //peripherals/splanc.touch/firmware:splanc_touch
```

> Update the touch module at 0x31 with splanc_touch.bin.

This works over the Qwiic cable. If it is interrupted, run it again.

### Where this was run

| Step                                           | Hardware                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Flash two modules, then update both            | ESP32-P4 dev kit ([#978](https://github.com/fughilli/splanc/pull/978))                    |
| Pad A switches the lamp, pad B sets the hue    | The same, both modules on one cable ([#979](https://github.com/fughilli/splanc/pull/979)) |
| Flash and set addresses with the agent's tools | The same ([#980](https://github.com/fughilli/splanc/pull/980))                            |
| The driver starts again after a restart        | The same ([#975](https://github.com/fughilli/splanc/pull/975))                            |

(agent-new-module)=

## Example 2: a module that isn't in the registry

The APDS-9960 is a small sensor that notices a hand about 10 cm away. Several makers sell it
with a Qwiic plug. We use it to make a piece glow when someone reaches for it.

```{note}
This example has **not run on a real sensor yet**. We wrote the driver from the datasheet and test it
against a simulated sensor on every change. Expect to adjust the threshold.
```

### 1. Identify it

> What is on the sensor bus?

The scan shows address `0x39` and suggests the APDS-9960. `find_peripheral` finds no entry, so
the agent has to write a driver.

### 2. Give it the datasheet

> It's an APDS-9960. Here is the datasheet. I want a value from 0 to 1 for how close a hand is, and an
> event when a hand arrives.

Say what you want to get out, not how to do it. For this job, the driver needs only four facts
from the datasheet:

| Fact                 | Value                                                 |
| -------------------- | ----------------------------------------------------- |
| Address              | `0x39`                                                |
| ID register          | `0x92` contains `0xAB`                                |
| How to switch it on  | Write 5 to `0x80`: bit 0 is power, bit 2 is proximity |
| Where the reading is | `0x9C`: one byte, larger means closer                 |

Check these against the datasheet yourself. They are where a mistake is most likely.

### 3. Read the driver

```{literalinclude} ../docs/examples/hand_near.fx
:language: cpp
```

It follows the same pattern as {doc}`the splanc.touch driver <line-by-line>`: is it there, is
it the right part, then read. The event has two thresholds. Without that, a hand at the edge
would fire it again and again.

### 4. Load it and look

> Load it with a poll every 50 ms, and show me the values while I move my hand.

| What you see in `driver_state` | What to do                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------- |
| `hand_ok` stays 0              | The part isn't answering, or its ID is different. Scan again and compare the ID |
| `hand_near` is always 0        | The sensor is not switched on, or your hand is too far away                     |
| `hand_near` is never near 0    | It sees its own cover or the table. Move it, or raise the threshold             |
| `hand_arrive` never counts     | Lower `cfg_threshold`                                                           |

Tell the agent what you see. It changes the driver and loads it again within seconds.

### 5. Use it

```{literalinclude} ../docs/examples/hand_glow.fx
:language: cpp
```

### 6. Share it

When it works on the real part, ask the agent to prepare an entry for the registry. It writes
the files and the description, and you open the pull request.
{doc}`../peripherals/CONTRIBUTING` lists what belongs in it, including the readings from your
module.

## USB devices

An agent can't write a driver for a USB device yet, not even on the ESP32-P4
([#1998](https://github.com/fughilli/splanc/issues/1998)). There are two ways that work today:

- **A Vive tracker** plugs into an ESP32-P4. The support is part of the firmware
  ({doc}`guide <../docs/guides/vive-tracker-lamp>`).
- **Any other device** plugs into a computer. Ask the agent to write a small script that reads
  it and sends the values to your piece. {doc}`../hardware/usb` has one to start from.

## Check these yourself

The agent can't see your wiring. Before you connect power:

- **Voltage:** the module must work at 3.3 V, and must not put 5 V on any signal wire.
- **Pins:** tell the agent which pins you used. The engine refuses pins that belong to the
  LEDs, USB or flash memory, but it can't know what else you connected.
- **Addresses:** no two modules may share one.
- **Datasheet facts:** address, ID, and every register the driver **writes** to. A wrong write
  can change a module's saved settings.

## What can't work

- **Two drivers at once.** Ask for one driver that reads both modules
  ([#982](https://github.com/fughilli/splanc/issues/982)).
- **Parts that need two-byte writes** or two-byte register addresses. `i2c_write` sends one
  byte to a one-byte register. Some parts, such as the VCNL4040, expect two bytes at once
  ([#2027](https://github.com/fughilli/splanc/issues/2027)).
- **Most serial modules.** The serial format is fixed ({doc}`engine`).
- **Fast data**, such as sound or pictures. A driver polls every 5 ms at most.
