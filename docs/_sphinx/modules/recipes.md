# Recipes for interactive pieces

Small projects to build from. Each one says what it needs and how far it has been tested. Every
program on this page is compiled by an automated test.

| Recipe                                         | You need                                      | Works with                |
| ---------------------------------------------- | --------------------------------------------- | ------------------------- |
| {ref}`Tilt and shake <recipe-tilt>`            | A motion sensor                               | Firmware 1.19.5           |
| {ref}`A touch lamp <recipe-touch>`             | One splanc.touch                              | Firmware 1.19.5           |
| {ref}`Two pads, two jobs <recipe-pads>`        | Two splanc.touch                              | Firmware 1.19.5           |
| {ref}`Magic rocks <recipe-rocks>`              | Two ESP32-C6 pieces, one with a motion sensor | `main` only, not released |
| {ref}`Touch one, light all <recipe-touch-all>` | Several ESP32-C6 pieces and a splanc.touch    | `main` only, not released |
| {ref}`Light on the beat <recipe-beat>`         | A splanc.mini                                 | Not released yet          |

(recipe-tilt)=

## Tilt and shake

The piece is a glass filled with light. Tilt it and the surface stays level. Tap or shake it
and it flashes.

1. Connect an MPU-6050 module to the sensor pins ({doc}`where <../hardware/overview>`), fix it
   firmly to the piece, and restart the piece.
2. Ask the agent to check it (`read_sensors`) and to calibrate its level position
   (`calibrate_sensors`). Hold the piece still and upright for that.
3. Start this effect:

```{literalinclude} ../agent/skill/examples/imu_tilt.fx
:language: cpp
:start-at: uniform vec3  imu_gravity
```

No sensor yet? Then the `imu_` values are sliders, and you can try the effect in the editor.

**Tested:** the motion code, with a simulated sensor.

(recipe-touch)=

## A touch lamp

Tap for the next color. The lamp gets brighter while you touch it.

1. Connect a {doc}`splanc.touch <touch>` and start its driver.
2. Start this effect:

```{literalinclude} ../docs/examples/touch_hue.fx
:language: cpp
```

**Tested:** the driver on real hardware. This effect was only compiled.

(recipe-pads)=

## Two pads, two jobs

Pad A turns the lamp on and off. A tap on pad B changes the color, and holding pad B lets the
color drift.

1. Give the modules the addresses `0x31` (A) and `0x30` (B) ({doc}`how <touch>`).
2. Start the driver
   [`two_touch.fx`](https://github.com/fughilli/splanc/blob/main/peripherals/splanc.touch/examples/two_touch.fx)
   (`deploy_driver`). It reads both modules and separates a tap from a hold.
3. Connect pad A to the lamp's power (`wire_trigger` with `touch_a`).
4. Start the effect:

```{literalinclude} ../peripherals/splanc.touch/examples/touch_lamp.fx
:language: cpp
:start-at: uniform trigger touch_b
```

**Tested:** on an ESP32-P4 dev kit with two modules
([#979](https://github.com/fughilli/splanc/pull/979)).

(recipe-rocks)=

## Magic rocks

```{note}
On `main`, not in firmware 1.19.5. The pieces need an ESP32-C6.
```

Hold a rock in your hand and tilt it. The light on all the other pieces turns with it.

```{mermaid}
flowchart LR
    rock["The rock<br/>motion sensor"] -- "imu/gravity<br/>up to 20 times a second" --> a["Piece A"]
    rock --> b["Piece B"]
```

1. Put a controller, a motion sensor and a battery into the rock. It needs no program of its
   own.
2. Put the rock and the other pieces into one {doc}`mesh <../network/mesh>`.
3. Start this effect on the other pieces:

```{literalinclude} ../docs/examples/follow_tilt.fx
:language: cpp
```

Some pieces may be too far away to hear the rock directly. Ask the agent to send its topics
through the whole mesh (`publish_topic` with `scope: "mesh"`).

The other pieces follow only if they have no motion sensor themselves. A piece always prefers
its own sensor. To avoid that, give the rock's topics a prefix, such as `rock/`, and use
`topic "rock/imu/gravity"` in the effect.

**Tested:** between two ESP32-C6 boards, with a simulated sensor: half of the updates arrived
within 9 ms. Nobody has recorded a run with a real rock yet.

(recipe-touch-all)=

## Touch one, light all

```{note}
On `main`, not in firmware 1.19.5. The pieces need an ESP32-C6.
```

Tap one piece, and a wave of light runs through the whole room.

The piece with the touch module runs this driver. The `topic` in the first line publishes the
tap counter to the other pieces:

```{literalinclude} ../docs/examples/pad_topic.fx
:language: cpp
```

All pieces run this effect:

```{literalinclude} ../docs/examples/pad_flash.fx
:language: cpp
```

The wave starts at the origin of the room, so the pieces need
{doc}`room positions <../network/localization>`.

**Tested:** both programs were only compiled. Sending a driver's value to other pieces was
measured on two ESP32-C6 boards.

(recipe-beat)=

## Light on the beat

```{note}
Needs a {doc}`splanc.mini <mini>`, whose firmware is not in a release yet.
```

The light pulses with the music. When there is no clear beat, it follows the loudness.

1. Place a splanc.mini where it can hear the music.
2. Start this effect:

```{literalinclude} ../docs/examples/beat_pulse.fx
:language: cpp
```

**Several pieces:** put them into one {doc}`mesh <../network/mesh>`. Pieces with a microphone
share what they hear, and all pieces agree on one beat. No piece is in charge, so any of them
can leave. Pieces without a microphone follow the beat too.

**Tested:** in a simulation of a room with six pieces. In a loud room, the shared beat was
right more often than the best single microphone (score 1.00 instead of 0.67, where 1 is
perfect), and the pieces agreed within 3 ms. We have not measured it with several real boards
yet.

## Ideas to combine

- Use `touch_down` and `imu_shake` in the same effect. The motion sensor needs no driver, so
  both work together.
- Let a {doc}`Vive tracker <../docs/guides/vive-tracker-lamp>` or a
  {doc}`USB device <../hardware/usb>` drive a value.
- React to other pieces nearby with the topics `mesh/peers` and `mesh/nearest`
  ({doc}`list <../network/mesh>`).
