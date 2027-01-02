---
sd_hide_title: true
---

# splanc developer documentation

```{image} _static/splanc-icon.svg
:alt: splanc
:width: 440px
:align: center
```

<p style="text-align:center; font-size:1.15rem; margin-top:0.5rem;">
Splanc links separate light sculptures, so what you build becomes part of
something bigger than one piece.
</p>

Each piece runs on its own small controller. The controllers talk to each other
by radio, share one clock, and know where their LEDs are. So one effect can run
across a whole room, and a change on your phone reaches every piece on the same
frame.

These pages are for **makers and developers**: how the parts work, how to connect
your own hardware, and how to work on Splanc itself. If you only want to light up
one lamp, start with the {doc}`quickstart <docs/quickstart>` and the
[app](https://splanc.io/app). There is nothing to install.

## The three ideas

::::{grid} 1 1 3 3
:gutter: 3

:::{grid-item-card} 📡 Mesh networking
:link: network/mesh
:link-type: doc

Pieces talk to each other directly. Connect to one and control them all.
:::

:::{grid-item-card} ⏱️ Time sync
:link: network/time
:link-type: doc

All pieces share one clock. Changes land on the same frame, and animations never
drift apart.
:::

:::{grid-item-card} 📍 Localization
:link: network/localization
:link-type: doc

Your phone finds every LED in 3D. Each piece knows its place in the room.
:::

::::

{doc}`One wave across the room <network/example>` uses all three in one short
program.

## Build something

::::{grid} 1 2 2 3
:gutter: 3

:::{grid-item-card} 🚀 Quickstart
:link: docs/quickstart
:link-type: doc

From a bare ESP32-C6 and an LED strip to a mapped, animated piece.
:::

:::{grid-item-card} ✨ Write effects
:link: EFFECTS
:link-type: doc

The effects language, live controls and how fast effects run on the controller.
:::

:::{grid-item-card} 🔌 Connect hardware
:link: hardware/overview
:link-type: doc

Sensors, buttons, USB devices: plug them in and use their values in any effect.
:::

:::{grid-item-card} 🪨 Interactive pieces
:link: modules/recipes
:link-type: doc

Recipes: tilt, touch, several pads, and one piece that drives the others.
:::

:::{grid-item-card} 🎯 Track a moving piece
:link: docs/guides/vive-tracker-lamp
:link-type: doc

Plug a Vive tracker into an ESP32-P4, and light follows its position.
:::

:::{grid-item-card} 🧠 Use an AI agent
:link: subsystems/agent
:link-type: doc

Let an agent write effects and control every piece in the room.
:::

:::{grid-item-card} 🏠 Smart home
:link: docs/guides/home-assistant
:link-type: doc

Use your pieces in Home Assistant, Apple Home and other Matter apps.
:::

::::

## Work on Splanc

::::{grid} 1 2 2 3
:gutter: 3

:::{grid-item-card} 🧭 Architecture
:link: architecture
:link-type: doc

The parts of the system and what they send each other.
:::

:::{grid-item-card} 🛠️ Developing Splanc
:link: DEVELOPERS
:link-type: doc

Build, test, and run the pipeline without hardware.
:::

:::{grid-item-card} 🧩 Subsystems
:link: subsystems/index
:link-type: doc

One page per component, with its key files and build targets.
:::

:::{grid-item-card} 🔬 Design notes
:link: design/index
:link-type: doc

The reasons behind the design, and the measurements.
:::

:::{grid-item-card} 📜 The manifesto
:link: docs/manifesto
:link-type: doc

Why Splanc is built the way it is.
:::

:::{grid-item-card} 🆕 What's new
:link: docs/whats-new
:link-type: doc

Recent changes.
:::

::::

```{toctree}
:hidden:
:caption: Overview

Quickstart <docs/quickstart>
architecture
What's new <docs/whats-new>
The manifesto <docs/manifesto>
```

```{toctree}
:hidden:
:caption: Pieces that work together

network/mesh
network/time
network/localization
network/example
```

```{toctree}
:hidden:
:caption: Connect hardware

hardware/overview
hardware/qwiic
hardware/usb
Build a Vive-tracked lamp <docs/guides/vive-tracker-lamp>
drivers/engine
drivers/line-by-line
drivers/agent
The peripheral registry <peripherals/README>
Add a module to the registry <peripherals/CONTRIBUTING>
splanc.touch registers <peripherals/splanc.touch/REGISTERS>
```

```{toctree}
:hidden:
:caption: Interactive pieces

modules/touch
modules/recipes
```

```{toctree}
:hidden:
:caption: Guides

User guide <docs/user-guide>
Raspberry Pi bridge <docs/pi-bridge>
Host player: WLED / DDP / Art-Net <docs/host-player>
Use Splanc from a cloud agent <docs/guides/cloud-agent>
Use Splanc lamps in Home Assistant <docs/guides/home-assistant>
Splanc lamps in Apple Home and other Matter apps <docs/guides/matter>
Run your own relay with Tailscale <docs/guides/relay-tailscale>
```

```{toctree}
:hidden:
:caption: Effects

EFFECTS
docs/fx-vm-performance
```

```{toctree}
:hidden:
:caption: Work on Splanc

DEVELOPERS
Getting started <README>
subsystems/index
docs/runbook
The constitution <docs/CONSTITUTION>
Feature-preview clips <docs/release-clips>
Firmware releases <docs/firmware-release>
Agent and bridge releases <docs/agent-bridge-release>
Roadmap <next_steps>
```

```{toctree}
:hidden:
:caption: Background

design/index
led-mapper-design
docs/decisions
Requirements-driven development <docs/requirements-driven-development>
Infrastructure risk analysis <docs/infra-risk-analysis>
```

```{toctree}
:hidden:
:caption: Meta

about-these-docs
```
