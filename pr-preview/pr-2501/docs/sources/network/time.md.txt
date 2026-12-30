# Time sync

Two lamps that start the same animation drift apart. Every controller's clock runs
slightly fast or slow, and after an hour the difference is easy to see. Splanc keeps
the clocks of all pieces together, so an effect can run for days and stay in step.

```{mermaid}
flowchart TB
    subgraph A["Piece A"]
        ca["own clock"] --> ma["mesh time"]
    end
    subgraph B["Piece B"]
        cb["own clock"] --> mb["mesh time"]
    end
    ma <-- "time beacons, every 0.5 s" --> mb
    ma --> fa["frame 4711"]
    mb --> fb["frame 4711"]
```

## What you need

| Feature                                            | Status                                         |
| -------------------------------------------------- | ---------------------------------------------- |
| Mesh time, changes on the same frame, `phase_sync` | Released: firmware 1.19.5                      |
| Schedules by time of day, sunrise and sunset       | Released: firmware 1.19.5, app 1.23.0          |
| Keeping pieces together without a mesh             | Released: needs the bridge or an agent running |

## Try it: an animation that never drifts

Write motion with `phase_sync` instead of adding up time yourself:

```glsl
uniform float speed : 0.0 .. 2.0 = 0.25;  // turns per second
state float ph;                           // 0 to 1, then around again

void update() {
  phase_sync(ph, speed);
}

vec3 shade(Led led) {
  return hsv2rgb(vec3(ph, 1.0, 0.5));
}
```

Put your pieces in a {doc}`mesh <mesh>`, turn on **Control the whole mesh**, and
start this effect. All pieces show the same color at the same moment. Restart one of them:
once it has the shared time again, it lands on the same color as the others. It
doesn't start over.

`phase_sync` works out the phase from the shared time, not from the frames this piece
has drawn. That's why a piece that joins an hour late still matches. Without a shared
time, it runs on the piece's own clock. The {doc}`effects guide <../EFFECTS>` has the
exact rules, including what happens when you change `speed` during a show.

## How the clocks agree

There is no master clock. Twice a second, each piece sends a beacon with its time.
Every piece compares the beacons it hears, ignores clocks that don't fit, and
adjusts its own mesh time slightly. It adjusts by at most 0.05 %, so nothing jumps.
If one piece is switched off, the others carry on.

The pieces also draw frames on a common grid of 12.5 ms (80 frames per second), so
"the same time" also means "the same frame".

## Changes at an exact moment

A change can carry the time when it should happen (`apply_at_ms`). The message goes
out early, every piece stores it, and all of them apply it on the same frame. Lost
or slow messages don't show, as long as they arrive before that time.

You rarely set this yourself. The app adds it when you control a whole mesh, and the
agent adds it when it changes several pieces at once.

If you write your own client, the time is in milliseconds on the shared show clock.
150 ms ahead is enough for one or two hops, and 300 ms for three. A change that
arrives too late is applied at once and counted as late.

## Schedules

Each piece can store 24 rules, such as "at 07:00 on weekdays, fade up" or "30 minutes
before sunset, switch to the evening effect". The rules run on the piece itself, so
they work without a phone. In a mesh, a rule fires on the same frame on all pieces.

A rule needs the time of day. A piece gets it from the app, the bridge, the internet
or a clock chip on its sensor connector.
The {doc}`wall clock note <../docs/design/wall-clock>` lists the supported chips.
Effects can read the time
of day too, through the `clock` uniforms.

## Without a mesh

The bridge or an agent can keep separate pieces together over Wi-Fi. It measures each
clock every 30 seconds and corrects it in steps of 2 ms or less. It has to keep
running during the show. The goal is a difference under 10 ms. A simulation of ten
pieces over three hours stayed within that. The test on real boards allows 20 ms.

## How exact is it?

Measured on three ESP32-C6 boards in one mesh. The reference was the access point's
own radio beacons, which all boards hear at the same instant.

| Measurement                                           | Median   | Worst    |
| ----------------------------------------------------- | -------- | -------- |
| Difference between two mesh clocks                    | 0.032 ms | 0.047 ms |
| A scheduled change, difference between the boards     | 0.28 ms  | 0.76 ms  |
| The same, while one board is also busy with Bluetooth | 0.37 ms  | 1.99 ms  |

In both change tests, all three boards changed on the same frame in 24 of 24 rounds. A
restarted board had the shared time again 5 seconds after it got its key.

We have not measured larger groups on real hardware.

## Going deeper

- {doc}`Mesh time <../docs/design/mesh-m4>`: how this was built and measured, with plots.
- {doc}`A synced show <../docs/design/synced-show>`: long shows without a mesh.
- {doc}`Schedules <../docs/design/schedule>` and {doc}`wall clock <../docs/design/wall-clock>`.
