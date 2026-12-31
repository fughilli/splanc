# Mesh networking

Controllers in the same mesh talk to each other directly by radio. You connect to
one of them, and the change you make reaches all of them. It takes effect on the
same frame everywhere.

Use a mesh when several pieces should act as one: one effect across a room, one
brightness slider for ten lamps, or one piece that drives the others.

```{mermaid}
flowchart LR
    phone["Phone or agent"]
    subgraph mesh["One mesh"]
        g["Piece A<br/>(gateway)"]
        b["Piece B"]
        c["Piece C"]
        d["Piece D"]
        g <--> b
        g <--> c
        b <--> d
        c <--> d
    end
    phone -- "Wi-Fi or Bluetooth" --> g
```

No piece is special. The **gateway** is whichever piece your phone is connected to
at the moment. Messages are passed on from piece to piece, so a piece that can't
hear the gateway still gets them.

## What you need

| Feature                                                                  | Status                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Create a mesh, add and remove pieces, control all of them, share effects | Released: firmware 1.19.5, app 1.23.0                                    |
| An ESP32-P4 board as the gateway                                         | Released: firmware 1.19.5                                                |
| See nearby pieces and invite them                                        | Released: firmware 1.19.5, app 1.23.0                                    |
| Topics (pieces share values)                                             | On `main`, not released                                                  |
| Scenes (each piece plays its own part)                                   | App 1.23.0 has the screens; the firmware part is on `main`, not released |
| Topics and scenes on an ESP32-P4 board                                   | Not built                                                                |
| Pieces that join and then never use your Wi-Fi                           | On `main`, not released                                                  |

## Try it

You need two or more controllers that you have already set up in the app.

1. In **Devices**, tap one piece, then **Open device details**, and tap **Create a mesh**.
2. Pick the other pieces and give the mesh a name. The app sets each one up and
   shows them joining.
3. In the **Mesh** section, turn on **Control the whole mesh**.
4. Start an effect or move a slider. Every piece follows.

The app creates an admin key for the mesh and keeps it on that phone. **Back up
this mesh** saves the key as text. Without the backup, only that phone can manage
the mesh. The {doc}`user guide <../docs/user-guide>` describes every button.

## How a piece joins

| Way           | What happens                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Added**     | The app connects to the piece and gives it the mesh's secret. It joins in about 5 seconds.                           |
| **Admitted**  | A piece without the secret asks to join. The app shows it, and you tap **Admit**.                                    |
| **Invited**   | The app lists pieces nearby that are in no mesh. You tap **Join**, and the mesh sends the piece a signed invitation. |
| **Open mesh** | While **Open mesh (show mode)** is on, any Splanc device nearby that is in no mesh joins by itself.                  |

To invite a piece, open the **Mesh** section of a piece that is already in the mesh, on
the phone that created it. **Nearby fixtures** lists what the mesh hears; a new piece
shows up within a minute. After you tap **Join**, it can take up to a minute and a half
until the piece is in the mesh. The invitation comes from the mesh, not from your phone.
If a piece isn't ready to join, its row says what to do, such as switching it off and on.

```{warning}
A device that joins an open mesh becomes a **full member**, the same as your own
pieces. There is no limited guest role yet. Turn open mode off when everyone you
expect has joined. Closing the mesh stops new devices, but those that joined stay
until you remove them.
```

Removing a piece with **Block it for good** changes the mesh's keys, so the removed
piece can't read or send anything a minute later.

## What travels over the mesh

- **Control:** effect choice, sliders, brightness, crossfades, saved looks, loops and
  schedules. Commands are signed by the mesh's admin, and each piece checks them.
- **Effects:** the compiled program is sent once, checked on every piece, and
  started everywhere on the same frame. A piece that joins or restarts later
  catches up, as long as an app or agent is connected to the mesh.
- **Time:** short beacons that keep the clocks together. See {doc}`time`.
- **Status:** every 10 seconds each piece reports its frame rate, free memory and
  neighbors. The app draws this as the mesh map.

Everything else needs a direct connection to the piece: LED maps, room positions,
names, power, video textures and Wi-Fi settings.

On the radio, the pieces use their own small Wi-Fi frames (about 200 bytes of
data each), encrypted with the mesh's key. Bluetooth links and the local network
can carry the same messages. All pieces must be on the same Wi-Fi channel. Pieces on
the same access point are on the same channel already.

## Topics: one piece drives the others

```{note}
On `main`, not in firmware 1.19.5.
```

A **topic** is a named value that one piece publishes and any other can read. The
newest value wins. An effect reads a topic through a uniform:

```{literalinclude} ../docs/examples/follow_tilt.fx
:language: cpp
```

Put a motion sensor in one piece and this effect on the others. Tilt the first
piece, and the light moves around on the rest. The piece with the sensor needs no
extra code: a controller with a supported motion sensor (the MPU-6050 family) publishes
the `imu/` topics by itself.

| Topic                          | Value                                                                |
| ------------------------------ | -------------------------------------------------------------------- |
| `imu/gravity`                  | Which way is down for that piece                                     |
| `imu/quat`                     | Its orientation                                                      |
| `imu/gyro`, `imu/lin_accel`    | How fast it turns; its acceleration without gravity                  |
| `imu/shake`, `imu/shake_count` | How hard it is shaken; how many shakes so far                        |
| `imu/tap`                      | Goes up by one with every tap                                        |
| `mesh/peers`                   | How many neighbors this piece hears (worked out locally)             |
| `mesh/nearest`                 | Direction and distance to the nearest piece, from the room positions |

A driver can publish its own values: `export float spin : topic "rock/spin";`.
Topic names use lowercase letters, digits, `_` and `/`, up to 23 characters. A
topic carries 1 to 16 numbers and is sent up to 20 times a second by default. By
default it reaches direct neighbors only; an agent can widen it to the whole mesh.

**Measured:** two ESP32-C6 boards, 20 updates a second for 30 seconds. All 607
updates arrived. Half took 9 ms or less, 99 % took 22 ms or less, and the slowest
took 71 ms. The values came from a simulated sensor, because the test boards have
no motion sensor.

## Scenes: each piece plays its own part

```{note}
App 1.23.0 has the screens: **Effects**, then **Scenes**, to make a scene, and
**Show mode** to start one. The pieces need firmware that is on `main` but not released.
With firmware 1.19.5, Show mode says that the lamp's firmware doesn't keep scenes yet.
```

A **scene** says which piece shows which effect. For example, the rock shows its
own glow, the ring follows the rock, and everything else dims. Pieces store the scenes
and their effects, so starting one is a single short message. Each mesh can hold 8
scenes with up to
6 parts each. The {doc}`design note <../docs/design/mesh-messaging>` has the details.

## How far this has been tested

| Test                                            | Result                                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| Brightness change, 3 boards, phone on Wi-Fi     | Same frame on all three in 24 of 24 rounds; answered in 52 ms (median) |
| Brightness change, 3 boards, phone on Bluetooth | Same frame in 12 of 12 rounds; answered in 211 ms (median)             |
| Effect switch, 3 boards                         | Same frame in 8 of 8 rounds; 0.6 to 0.9 seconds from tap to switch     |
| Late joiner / restarted piece                   | Shows the current effect after 5.7 s / 1.4 s                           |
| More than 4 boards                              | Simulator only (up to 32 pieces)                                       |

The boards were ESP32-C6 on a test rig, close together. We have not measured range
across a large site.

## Limits

- **Effect size:** an effect for the whole mesh can be 4 KB when compiled if an
  ESP32-C6 is in it.
- **Memory:** the mesh needs about 40 KB of memory on an ESP32-C6. A piece with many
  LEDs may not have that much free. In a test with one LED output, 512 LEDs left enough
  room to listen for an open mesh and 600 did not. The app says so when it happens.
- **Catching up needs a manager:** a piece that restarts while no app or agent is
  connected plays the effect it had stored, and picks up the current one the next
  time you connect.

## Going deeper

- {doc}`Mesh design <../docs/design/mesh>`: the full design, including security.
- {doc}`Discovery and invitations <../docs/design/mesh-discovery-invite>`: finding and
  inviting pieces.
- {doc}`Gateway tests <../docs/design/mesh-m5>` and
  {doc}`effect sharing tests <../docs/design/mesh-m6>`: the measurements above.
- {doc}`Mesh messaging <../docs/design/mesh-messaging>`: topics, neighbors and scenes.
