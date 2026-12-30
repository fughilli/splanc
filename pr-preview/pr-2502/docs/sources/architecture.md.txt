# Architecture

A Splanc installation is a group of light sculptures that act together. This page
shows the parts, what they send each other, and which part does which job. For
how to build and run them, see {doc}`DEVELOPERS`.

## The whole system

```{mermaid}
flowchart TB
    app["App<br/>(phone or browser)"]
    agent["Agent or bridge<br/>(optional)"]
    subgraph room["The room"]
        a["Piece A<br/>controller + LEDs"]
        b["Piece B<br/>controller + LEDs"]
        c["Piece C<br/>controller + LEDs<br/>+ sensor"]
        a <-- "mesh: control, effects, time" --> b
        b <-- "mesh" --> c
        a <-- "mesh" --> c
    end
    app -- "Wi-Fi or Bluetooth" --> a
    agent -- "Wi-Fi" --> a
```

- **Pieces.** Each one has its own controller, usually an ESP32-C6. It stores its
  effect, its LED map and its place in the room. It keeps running when the phone, the
  bridge or the Wi-Fi goes away.
- **The app** maps the LEDs, edits effects and controls the pieces. It is a web page that
  talks to the pieces directly.
- **The agent or bridge** is optional. It lets an AI agent, a smart home or a cloud
  service control the pieces.

No piece is in charge. The app connects to any one of them, and that piece passes
messages on.

## What makes separate pieces act as one

| Question                  | Answer                                                       | Page                        |
| ------------------------- | ------------------------------------------------------------ | --------------------------- |
| How do they talk?         | Directly by radio, from piece to piece                       | {doc}`network/mesh`         |
| How do they stay in step? | They share one clock and one frame grid                      | {doc}`network/time`         |
| Where is each LED?        | A phone maps the LEDs; each piece has a position in the room | {doc}`network/localization` |

Together, these mean that pixels never travel over the network. Each piece gets the same small
program, knows the time and knows where it stands, so it can calculate its own part of the
picture. {doc}`network/example` shows this in one short effect.

## Inside one piece

```{mermaid}
flowchart LR
    net["Network<br/>Wi-Fi · Bluetooth · mesh"]
    store["Stored on the piece<br/>effect · LED map · room position<br/>schedules · driver"]
    drv["Driver engine<br/>reads sensors"]
    pool["Live values<br/>sensors · clock · sliders"]
    vm["Effects engine<br/>one color per LED,<br/>every frame"]
    leds["LEDs"]
    net --> store --> vm
    net --> pool
    drv --> pool --> vm --> leds
```

Drawing comes first. The network and the drivers run beside it, so a slow connection or
an unplugged sensor doesn't stop the light.

There are two kinds of controller:

- **ESP32-C6:** one chip does everything. This is the usual choice.
- **ESP32-P4 with an ESP32-C6:** the P4 draws and the C6 handles the radio. It is for
  larger pieces and for the Vive tracker ({doc}`docs/design/p4-c6-split`).

There is also a player for a Raspberry Pi or a computer ({doc}`docs/host-player`).

## From a phone capture to a map

The phone finds the LEDs with a blinking color code. The controller blinks, the camera
watches, and a solver turns many views into one 3D position per LED.

```{mermaid}
sequenceDiagram
    participant P as App (phone)
    participant C as Controller
    P->>C: start mapping
    C->>C: blink the color code
    loop every camera frame
        P->>P: find the spots, read the code
    end
    P->>P: solve the 3D positions
    P->>C: store the map
```

{doc}`subsystems/reconstruction` covers the solve and how exact it is.

## From an effect to light

Effects are written in a small language that looks like GLSL. A compiler turns them into
compact bytecode (`.fxb`), and a small virtual machine runs it. The same machine runs in
three places, so the preview shows what the piece will show.

```{mermaid}
flowchart LR
    src["effect source<br/>(.fx, GLSL-ish)"]
    comp["fx_compiler<br/>(single-pass → .fxb)"]
    fxb[".fxb container<br/>bytecode + uniform manifest"]
    subgraph vm["fx_vm — one VM, three hosts"]
        c6["ESP32-C6<br/>(on device)"]
        wasm["wasm<br/>(browser preview)"]
        host["host<br/>(golden tests)"]
    end
    map["per-LED xyz map"]
    src --> comp --> fxb --> vm
    map --> vm
    vm --> out["per-LED RGB<br/>every frame"]
```

{doc}`EFFECTS` describes the language, and {doc}`docs/fx-vm-performance` has the
measured speed on the controller. The design notes explain
{doc}`the runtime <docs/design/effects-runtime>` and
{doc}`the compiler <docs/design/effects-compiler>`.

## Agents and the bridge

The same control protocol that the app speaks is also the interface for AI
agents. The `agent/` hub is an MCP server and CLI. It finds every player on the
LAN (mDNS `_splanc._tcp`, then each player's `/.well-known/splanc.json`
manifest), compiles and previews effects with the toolchain matching each
player's firmware, checks frame budgets, and deploys across the whole room. Each
fixture has a pose in a shared room frame (`led.room`), and every player gets
one time base, so a single effect spans several fixtures in step.

```{mermaid}
flowchart LR
    a["AI agent"] -- "MCP / CLI" --> hub["agent hub<br/>(agent/)"]
    hub -- "mDNS + manifest" --> d1["player 1"]
    hub -- "mDNS + manifest" --> d2["player 2"]
    hub -- "wss: .fxb · uniforms ·<br/>pose · time base" --> d1
    hub -- "wss" --> d2
```

The device stays thin (render, persist, advertise) and the intelligence lives
in the bridge; {doc}`subsystems/agent` has the details and
{doc}`docs/manifesto` the reasoning.

Agents that run in the cloud can't see the LAN. For them, `splanc-agent bridge`
runs the same hub on an always-on LAN host and keeps an outbound WebSocket to
the cloud relay (a Cloudflare Worker with one Durable Object per bridge), which
exposes it as a remote MCP server that pairs with a code shown on the bridge.
See {doc}`docs/design/cloud-relay` and {doc}`docs/guides/cloud-agent`.

## Where to go next

- {doc}`network/mesh`, {doc}`network/time` and {doc}`network/localization`: the three
  ideas in detail.
- {doc}`subsystems/index`: one page per component, with files and build targets.
- {doc}`DEVELOPERS`: build, test, and run the pipeline, with or without hardware.
- {doc}`docs/manifesto`: why the system is built this way.
