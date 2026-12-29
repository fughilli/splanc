# Design notes

Deep dives and durable rationale — the "why" behind the subsystems. These are the
project's own design docs, folded into the site as-is.

## Effects

```{toctree}
:maxdepth: 1

The effects runtime <../docs/design/effects-runtime>
The effects compiler <../docs/design/effects-compiler>
Performance monitoring <../docs/design/perf-monitoring>
FX decks, crossfade & uniform keypoints <../docs/design/uniform-keypoints>
FX debugger: pause, inspect, replay <../docs/design/fx-debugger>
On-device effect store <../docs/design/effect-store>
```

## Capture, solve & reconstruct

```{toctree}
:maxdepth: 1

VIO solver exploration <../docs/vio-exploration>
Strided (diffuse) capture <../docs/design/strided-capture>
Blob-detection playbook <../docs/blob-detection-playbook>
ESP32 LED-mapping plan <../docs/esp32-led-mapping-plan>
```

## Firmware memory & verification

Why and how the ESP32-C6 player went from 1.6 KiB to ~87 KiB of worst-case
free heap, and how that is kept true (see also {doc}`../docs/manifesto`).

```{toctree}
:maxdepth: 1

RAM budget <../docs/design/ram-budget>
Memory regions & the mode model <../docs/design/memory-regions>
Post-boot heap census <../docs/design/heap-census>
Kani under Bazel <../docs/design/kani-bazel>
mbedtls dynamic buffers <../docs/design/mbedtls-dynamic-buffers>
```

## Hardware platforms

```{toctree}
:maxdepth: 1

ESP32-P4 + ESP32-C6 split player <../docs/design/p4-c6-split>
```

## Mesh, time & localization

To use these features, start with {doc}`../network/mesh`, {doc}`../network/time` and
{doc}`../network/localization`.

```{toctree}
:maxdepth: 1

Mesh networking <../docs/design/mesh>
Finding and inviting pieces <../docs/design/mesh-discovery-invite>
Topics, neighbors and scenes <../docs/design/mesh-messaging>
Mesh time, measured <../docs/design/mesh-m4>
The gateway, measured <../docs/design/mesh-m5>
Effect sharing, measured <../docs/design/mesh-m6>
Membership and admin sessions <../docs/design/mesh-m7>
LEDs and mesh memory <../docs/design/mesh-led-heap>
A synced show without a mesh <../docs/design/synced-show>
Schedules <../docs/design/schedule>
Wall clock <../docs/design/wall-clock>
Locating several pieces in one capture <../docs/design/multi-fixture-localization>
How a map is solved <../docs/design/mapping-solve-paths>
Distance by radio <../docs/design/mesh-ftm>
Sensors and drivers <../docs/design/sensor-core>
```

## Agents & multi-fixture

```{toctree}
:maxdepth: 1

Multi-fixture agent hub <../docs/design/agent-multi-fixture>
Cloud relay + LAN bridge <../docs/design/cloud-relay>
```

## App & platform

```{toctree}
:maxdepth: 1

App UX overhaul <../docs/design/app-ux-overhaul>
AI tiers (free / paid / self-serve) <../docs/design/ai-tiers>
iOS support <../docs/design/ios-support>
On-device models <../docs/design/on-device-models>
Effects demo <../docs/design/effects-demo>
```

## Requirements & traceability

```{toctree}
:maxdepth: 1

One test case, one requirement (FUG-89) <../docs/design/fug-89-case-ledger-v2>
```

## Cross-cutting

- {doc}`../docs/decisions` — the decision log: pinned versions and the rationale
  behind them.
- {doc}`../docs/runbook` — bootstrap, lockfile updates, and operational
  procedures.
