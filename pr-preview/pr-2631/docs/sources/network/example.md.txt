# One wave across the room

This example uses all three features at once: the {doc}`mesh <mesh>` delivers the effect,
{doc}`shared time <time>` keeps it in step, and {doc}`room positions <localization>`
tell each piece where it stands. The result is a band of light that leaves one piece
and arrives at the next.

**Works with** firmware 1.19.5 and app 1.23.0, on two or more ESP32-C6 pieces.

```{mermaid}
sequenceDiagram
    participant P as Phone
    participant A as Piece A (gateway)
    participant B as Piece B
    P->>A: effect
    A->>B: effect, over the mesh
    B-->>A: ready
    A->>B: start at frame N
    Note over A,B: both start on frame N
    Note over A: band passes at x = 0 m
    Note over B: band passes at x = 2 m, a moment later
```

## Set up the pieces

1. **Map** each piece with your phone ({doc}`quickstart <../docs/quickstart>`).
2. **Place** them in one room. Use {ref}`Adjust by hand <place-by-hand>` and line them up
   along the x axis. For example, put the first at 0 m, the second at 2 m and the
   third at 4 m.
3. **Link** them: in **Devices**, tap a piece, then **Open device details** and **Create a
   mesh**. Then turn on **Control the whole mesh**.

## The effect

```{literalinclude} ../docs/examples/room_wave.fx
:language: glsl
```

- `led.room.x` is where the LED stands in the room. Each piece knows its own pose, so
  the same program gives a different picture on each one.
- `phase_sync` gives every piece the same phase, including one that joins late.
- Each piece calculates its own light. The mesh doesn't stream pixels, so a lost
  message doesn't make the wave stutter.

## Run it

1. Open the effects editor, create a new effect and paste the program.
2. Start it on the connected piece. With **Control the whole mesh** on, it goes to all
   of them and they switch together.
3. Set `span` to the length of your room in meters. The band now takes `1 / speed`
   seconds from one end to the other.

An agent can do the same: _"Run a warm band of light through the room, one pass every
seven seconds."_

## If it doesn't look right

| What you see                                       | Likely cause                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------------- |
| All pieces light up at the same moment             | They have no pose, so each one thinks it stands at the origin                   |
| The band jumps backward from one piece to the next | The pieces are in a different order along x than you think. Check the 3D view   |
| One piece is out of step                           | It isn't in the mesh, or it restarted while nothing was connected. Open the app |
| A piece shows the old effect                       | It was out of reach. Start the effect again                                     |

```{note}
The program is compiled by an automated test on every change. The three parts were each
measured on real boards (see the pages above). This exact combination has not been run
as a hardware test.
```
