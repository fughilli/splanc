# Localization

To move light across a sculpture, an effect has to know where each LED is. To move
light across a room, it also has to know where each sculpture is. This page covers
both, and what Splanc can and can't do for pieces that move.

```{mermaid}
flowchart LR
    led["Each LED<br/>in its piece<br/><code>led.pos</code>"]
    pose["Each piece<br/>in the room<br/>(its pose)"]
    room["Each LED<br/>in the room<br/><code>led.room</code>"]
    led --> room
    pose --> room
```

## What you need

| What is located                      | How                                   | Status                                                                          |
| ------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------- |
| Every LED of one piece               | Walk around it with a phone           | Released                                                                        |
| Several pieces in one room, by hand  | Move them into place in the app       | Released                                                                        |
| Several pieces in one room, by phone | Film them together                    | Released, but not yet working on real pieces ([see below](#film-them-together)) |
| One moving piece                     | Vive tracker plugged into an ESP32-P4 | Released: ESP32-P4 firmware 1.19.5                                              |
| Distance between pieces by radio     | The controllers' own Wi-Fi radio      | Experimental, off by default, not checked against real distances                |
| Moving pieces by radio alone         |                                       | Not built                                                                       |

## The LEDs of one piece

The LEDs blink a color code while you walk around the piece with your phone. The phone
sees which LED is which, tracks its own movement, and works out a 3D position for each
LED. Positions are in meters, with +Y up.

Effects read them as `led.pos`. {doc}`Reconstruction <../subsystems/reconstruction>`
explains how the
positions are calculated, and the {doc}`quickstart <../docs/quickstart>` walks you
through your first map.

## Several pieces in one room

Each piece has its own map with its own origin. A **pose** says where that map sits in
the room: position, rotation and scale. The piece stores its pose, and effects then
read `led.room`, the LED's position in the room. For a piece without a pose, `led.room` is the
same as `led.pos`, so an effect written for a room still works on a single piece.

(place-by-hand)=

### Place them by hand

1. Map each piece.
2. In the app, open **Maps**, then ⋯ and **Localize room…**.
3. Pick the pieces, choose which one is the origin, and name the room.
4. Choose **Adjust by hand**. Move and turn each piece in the 3D view until it matches
   the room. The steps are 1, 5 or 20 cm.
5. Tap **Save poses**.

An agent can do the same if you tell it where things are: "the tree is 2 meters to the
left of the lamp, facing the same way".

(film-them-together)=

### Film them together

The same screen can also work out the poses from one phone capture that shows several
pieces at once.

```{warning}
Don't rely on this yet. In simulated rooms it is accurate: LEDs end up within 13 mm of
their true place (median; 95 % within 33 mm). The one recorded try on real hardware,
in November 2026 with two bright pieces of 1,260 LEDs each, found nothing.
[Issue #2028](https://github.com/fughilli/splanc/issues/2028) tracks getting it to work.
[Pull request #525](https://github.com/fughilli/splanc/pull/525) has the measurements and
the likely cause: this capture doesn't adjust the camera to very bright, dense LEDs. We have no
record of a successful run on real pieces. Place pieces by hand until this is fixed.
```

A pose is fixed. If you move a piece, place it again.

## A piece that moves

Live position works today with a Vive Tracker 3.0 and SteamVR base stations. The
tracker plugs into the USB port of an ESP32-P4 board, and effects read its position on every
frame. The {doc}`Vive guide <../docs/guides/vive-tracker-lamp>` has the parts, the
setup and example effects. The released ESP32-P4 firmware includes the tracker code. If you
build the firmware yourself, you have to turn it on.

If you only need to know how a piece is turned, tilted or shaken, a small motion
sensor is enough. Effects read it through the `imu_*` uniforms
({doc}`sensor design <../docs/design/sensor-core>`).

## Distance by radio

Controllers can measure how long a radio signal takes to reach another controller
and back. This works on the ESP32-C6 without extra parts, but it is a research
feature:

- It is off unless you turn it on over the USB console (`MESH RANGE on`).
- One measurement scatters by 0.3 to 0.8 m, and an average of 16 by 0.06 to
  0.23 m.
- After a restart, all distances of a pair can shift by up to 2.6 m. This is only partly fixed.
- We have never compared the results with measured distances.

So use it to experiment, not to place anything. The {doc}`ranging note
<../docs/design/mesh-ftm>` has the
measurements. Positions from these distances, and pieces that track each other as they
move, are not built.

## Going deeper

- {doc}`Locating several pieces <../docs/design/multi-fixture-localization>`: how one
  capture is meant to
  locate several pieces.
- {doc}`Solving a map <../docs/design/mapping-solve-paths>`: how a map is solved and
  when it is rejected.
- {doc}`Design spec <../led-mapper-design>`: the original design of LED mapping.
