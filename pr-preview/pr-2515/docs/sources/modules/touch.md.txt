# splanc.touch

splanc.touch is a touch button on a 25 mm square board. The whole back of the board senses your
finger, so you can hide it behind a cover. It connects with a Qwiic cable.

```{image} ../peripherals/splanc.touch/hardware/docs/product_shots/touch_3_top.png
:alt: The component side, with two Qwiic sockets, address jumpers, pull-up bridge and programming pads
:width: 100%
```

_The component side (a rendering). The other side is a plain black surface with a printed
finger symbol: that is where you touch._

## What you need

| Item       | Status                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The module | Our first boards work. The [design](https://github.com/fughilli/splanc/tree/main/peripherals/splanc.touch/hardware) is in the repository; there is no shop yet |
| Controller | ESP32-P4 or ESP32-C6 with firmware 1.19.5. We ran it on an ESP32-P4 dev kit                                                                                    |
| Driver     | Released, in the {doc}`registry <../peripherals/README>`                                                                                                       |
| Setup      | An AI agent connected to the piece ({doc}`how to set one up <../subsystems/agent>`)                                                                            |

## How it senses

The copper on the back and your finger form a tiny capacitor. A small processor on the module
measures it all the time and compares it with a slowly adjusted "nobody is here" level. When
the signal rises far enough above that level, the pad counts as touched.

The module does this by itself. The lamp only asks for the results, 50 times per second, and
doesn't miss anything in between, because the module counts the taps.

**Through a cover:** touch works through materials that don't conduct, such as wood, plastic or
glass, but not through metal. The module was designed for up to 6 mm of plywood. We haven't
recorded a measurement with a cover yet, so try yours before you glue it in.

## Connect it

1. Connect it with a Qwiic cable. A controller without a Qwiic socket needs four wires
   ({doc}`pins <../hardware/overview>`).
2. Ask the agent: _"Find the touch module and start its driver."_
   ({doc}`the steps in detail <../hardware/qwiic>`)
3. Say what a tap should do: _"Let a tap turn the lamp on and off."_

A module without firmware must be programmed first. The lamp can do that:
{ref}`follow this example <agent-touch>`.

## What effects get

| Name          | Kind  | Meaning                                        |
| ------------- | ----- | ---------------------------------------------- |
| `touch_tap`   | Event | One per tap                                    |
| `touch_long`  | Event | Held for a second                              |
| `touch_down`  | Value | 1 while touched, otherwise 0                   |
| `touch_delta` | Value | How strong the signal is. Useful for adjusting |
| `touch_ok`    | Value | 1 while the module is connected                |

## Several on one cable

Each module has two sockets, so you can chain them. Up to 16 fit on one bus, at the addresses
`0x30` to `0x3F`. All of them start at `0x30`, and there are two ways to change that:

- **Without soldering:** connect one new module at a time and ask the agent to give it the next
  address (`set_peripheral_address`). The module remembers it.
- **With solder:** close the jumpers A0 to A3. They add 1, 2, 4 and 8 to `0x30`.

Two more things to know:

- **Pull-ups:** each module has pull-up resistors behind a bridge marked **PU**. Cut the bridge
  on all modules but one. The ESP32-P4 dev kit has its own pull-ups, so cut it on all of them
  there.
- **One driver for all:** a piece runs one driver at a time. The {doc}`recipes <recipes>` show
  a driver that reads two modules.

We have run two modules on one cable, not more.

## Adjust the sensitivity

| Register | Name     | Standard | Effect                                                   |
| -------- | -------- | -------- | -------------------------------------------------------- |
| `0x10`   | `TH_IN`  | 20       | Lower: a lighter touch counts, and so does a thick cover |
| `0x11`   | `TH_OUT` | 10       | Must stay below `TH_IN`                                  |
| `0x12`   | `GAIN`   | `0x04`   | Higher: a stronger signal, and more noise                |

Watch `touch_delta` in `driver_state` with and without your finger, and set `TH_IN` about
halfway between. Ask the agent to write the registers with a small driver and to save them, or
they are lost when the power goes off. {doc}`../peripherals/splanc.touch/REGISTERS` describes
every register.

## Update it

The lamp can update a module over the normal Qwiic cable: _"Update the touch module."_
(`update_peripheral`). If the update is interrupted, run it again.

This replaces the running driver, so start the module's driver again afterwards. If the
module's own program hangs, you need the programming pads
([#984](https://github.com/fughilli/splanc/issues/984)).
