# Host player: Splanc on a Mac, driving WLED / DDP / Art-Net controllers

`//pi/player_rs:player_host` runs the Splanc player on a desktop host (macOS or
Linux) and drives LEDs through network pixel controllers instead of a Pi's SPI
bus. The controllers are treated as dumb pixel sinks. A WLED board in realtime
mode is the main target. Everything Splanc does is computed on the host: the
mapping patterns, LED counting and effect frames.

To the app it is one more fixture. You add it by address, map it with the phone
camera, and push effects to it. The session core is the same one the ESP32 and
the Pi players run. Effects run on the device's `fx_vm`, the same VM the browser
preview uses, so a fixture shows what the preview shows.

```text
 phone app ──wss──▶ player_host (Mac) ──UDP (DDP / Art-Net)──▶ WLED board ──▶ LEDs
                    session core + fx_vm
```

## Build and run

The repo's normal Bazel setup applies: Bazelisk, plus Nix for the toolchains,
which is what the `test-macos` CI job installs. The player needs nothing
Linux-only.

```sh
bazel build //pi/player_rs:player_host
bazel-bin/pi/player_rs/player_host --output ddp://wled-desk.local --leds 300 --name "Desk"
```

`bazel run //pi/player_rs:player_host -- --output … --leds …` works too.

| Flag                      | Meaning                                                                                                                                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--output SPEC`           | An output driver. Repeat it to split one strip across several controllers, in order. Default `null`.                                                                                                                         |
| `--leds N`                | The strip length. Defaults to the outputs' `#N` counts added together.                                                                                                                                                       |
| `--fps F`                 | The output frame rate. Default 40.                                                                                                                                                                                           |
| `--name NAME`             | The device name the app shows. Default "Splanc Host".                                                                                                                                                                        |
| `--serve-port P`          | The WSS port. Default 8443. Use a different port for each process.                                                                                                                                                           |
| `--state-dir DIR`         | Where the map and effect are saved (`""` keeps them in memory only). Default `~/Library/Application Support/Splanc/player_host/<port>` on macOS, `~/.local/state/splanc/player_host/<port>` on Linux.                        |
| `--start N`               | Show an N-LED mapping pattern at startup without the app, to check wiring.                                                                                                                                                   |
| `--output-latency-ms MS`  | Render effects MS milliseconds ahead of the shared time base, to cancel the network and controller latency to the LEDs. Default 0. See [Shared time and output latency](#shared-time-and-output-latency).                    |
| `--engine host\|firmware` | The effects layer. `host` (`fx.rs`) is the default. `firmware` runs the device's own effects layer; it is the default with `--artnet-layout`. See [Voxel cubes over Art-Net](#voxel-cubes-over-art-net-the-firmware-engine). |
| `--artnet-layout FILE`    | An Art-Net output laid out by a voxel-cube layout file. `--output artnet` (no `://`) marks where it sits among other outputs.                                                                                                |
| `--artnet-bind IP`        | Send the layout's Art-Net from this local address (the interface on the controllers' network).                                                                                                                               |
| `--fx-fps F`              | The same as `--fps`.                                                                                                                                                                                                         |
| `--voxel-pitch-m M`       | Voxel spacing for the map seeded from the layout. Default 0.05.                                                                                                                                                              |
| `--no-mdns`               | Don't advertise `_splanc._tcp` (firmware engine on macOS).                                                                                                                                                                   |
| `--mesh-gateway G`        | Join the lamps' mesh through a meshed fixture on this LAN: `auto` (any one), or `HOST[:PORT]` (port 47811). See [Mesh](#mesh-joining-the-lamps-through-a-gateway).                                                           |
| `--mesh-state-dir DIR`    | The mesh device key and mesh state. Default `<state-dir>/mesh`, or a new identity per run with `--state-dir ""`.                                                                                                             |
| `--osc-port P`            | OSC input to the active effect's uniforms, as on the device. Default 9000; `0` turns it off. See [UDP control](#udp-control-osc-and-the-console).                                                                            |
| `--console-port P`        | The log, to whoever last sent a datagram to this port (for 2 minutes). Default 9001; `0` turns it off.                                                                                                                       |
| `--udp-bind IP`           | The local address the OSC and console ports listen on. Default `0.0.0.0` (every interface).                                                                                                                                  |

### Output specs (`pi/player_rs/src/output.rs`)

| Spec                                         | Wire                                                                                                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ddp://host[:port]`                          | DDP to port 4048: 480 RGB pixels per packet, PUSH set on the last one. WLED takes it with no configuration.                                                                          |
| `artnet://host[:port][?universe=U][&sync=1]` | Art-Net ArtDmx to port 6454: 170 RGB pixels per universe, starting at universe `U` (a 15-bit port address). `sync=1` sends an ArtSync after each frame. Broadcast destinations work. |
| `null`                                       | Drops every frame, for timing the render loop with nothing attached.                                                                                                                 |

Add `#N` to give one output N pixels, for example
`--output ddp://a.local#300 --output ddp://b.local#150`. Outputs without a count
share the pixels left over. Unused pixels at the end of an output are sent dark.

Colour order: the player sends RGB. Set each strip's real colour order (GRB and
so on) in WLED. If you set a colour order in the app's hardware settings, it is
applied on top of that.

## WLED setup

1. Prefer wired Ethernet for the board. Mapping and effects stream on every
   frame, and Wi-Fi adds jitter.
2. In WLED, open **Config → LED Preferences** and set the LED count, GPIO and
   colour order for the strip.
3. Open **Config → Sync Interfaces → Realtime** and turn on _Receive UDP
   realtime_. DDP needs nothing else. For Art-Net, set _Type_ to Art-Net, set
   _Start universe_ to the same value as `?universe=`, and use the multi-RGB DMX
   mode.
4. The player keeps sending frames (black when idle), so WLED stays in realtime
   mode while the player runs. It falls back to its own effects after its
   realtime timeout once the player stops. If WLED also dims realtime data,
   check its realtime brightness setting (_Force max brightness_) so the app's
   brightness is the only one that applies.

## Using it from the app

1. Start `player_host`. It logs `add it in the app at wss://<this host>:8443`.
2. In the app, choose **Add device → Enter address** and enter
   `wss://<mac-hostname-or-ip>:8443`. The player uses a self-signed certificate,
   like the devices do. The app offers to trust it the first time (or open
   `https://<host>:8443` in the same browser and accept the warning); the page
   then confirms the certificate and shows the address to enter.
3. Map it the usual way: set the LED count, run the capture with the phone
   camera, and solve. The player shows the mapping patterns over DDP or Art-Net
   and reports back which frame it showed, as the devices do. Effects need the
   solved map on the player, so make sure the app uploads it.
4. Push effects from the Effects tab. The map and the active effect are saved to
   the state directory and come back after a restart.

## Shared time and output latency

The bridge's `align_time` (agent `alignTime`) gives every player the same effect
clock: it syncs each player's clock with `time_sync_ping` and sends
`set_time_base` with a common epoch in that player's own clock. The host player
and the Pi player advertise the `time_base` feature and take part like a C6:

- `time_sync_pong` is stamped with the player's monotonic clock (ms since the
  process started), the same clock the render loop reads.
- While a time base is set, effect `time` = (now − epoch) / 1000 s, held at 0
  before the epoch, and update()'s `dt` = this frame's time − the previous
  frame's, in whole Q16.16 ticks, so `phase += dt * speed` comes out the same
  on every synced player. The bridge's small drift-slewing epoch nudges (1–2 ms)
  flow into `dt` the same way they move `time`. The rule is the C6's
  (`time_base_frame` in `firmware/player_app/ffi.rs`, ported to
  `pi/player_rs/src/clock.rs`): `dt` is 0 before the epoch and 0 when shared
  time steps back, and when it jumps forward by more than a frame + 250 ms (a
  re-align) `dt` is the normal frame period. `set_time_base` with `clear` goes
  back to the free-running clock.

The Pi player only shows mapping and counting patterns today, so its time base
has nothing to drive yet. It is kept so an effects layer can use it.

### Output latency (`--output-latency-ms`)

A C6 lights its LEDs right after it renders a frame. A host player's frame goes
over UDP to a WLED board, which buffers it and drives the strip, so it lights
some milliseconds later. On the same effect time, the WLED fixture is behind.
`--output-latency-ms MS` makes the player render at shared time + MS. Set MS to
the measured latency and the two fixtures line up. Negative values work too.
The offset applies only while a time base is set. It is per player: run one
`player_host` per controller if two controllers need different offsets. The
welcome reports it as the feature string `output_latency_ms=MS`, and the
player logs it at startup.

How to measure it:

1. Put a C6 fixture and the WLED fixture side by side and run `align_time` on
   both.
2. Deploy an effect with a sharp edge in time, for example a full white flash for
   one frame each second: `vec3 shade(Led led) { return vec3(fract(time) < 0.05 ? 1.0 : 0.0); }`.
3. Record both with something that resolves a few ms:
   - A logic analyser on both data lines (the C6's LED GPIO and the WLED board's
     output pin). The gap between the starts of the two bursts is the latency,
     plus the difference in strip transfer time (about 30 µs per LED for
     WS2812). Compare the first LED of each strip.
   - Or a phone in slow-motion video (240 fps is about 4 ms per frame). Count the
     frames between the two flashes over a few flashes and average.
4. Restart `player_host` with `--output-latency-ms <gap>` and check again: the
   flashes should start in the same frame.

Typical values on wired Ethernet are about 10–40 ms. Wi-Fi adds more and varies
more. The latency changes with the frame rate, the LED count and WLED's settings,
so measure again when you change those.

Scheduled commands: `pi/player_rs/src/schedule.rs` and `server::apply_due` hold
the seam for an `apply_at` time on control commands. The render loop applies due
commands at each frame boundary, at now + the output latency, so a scheduled
change lands ahead by the same offset as the effect clock.

## Mesh: joining the lamps through a gateway

A Mac has no way to send the mesh's 802.11 frames, so the player joins the mesh through
one lamp that is already in it, on the same network: a C6 netstack lamp or a P4 + C6
lamp. That lamp carries the player's mesh frames over UDP 47811 (its "IP leg", see
`docs/design/mesh-pi-transport.md` §2.6). The player is then a normal member: you can
control it through any gateway, and it gets shared effects, the show epoch and time.

```sh
bazel-bin/pi/player_rs/player_host --output ddp://wled-desk.local --leds 300 --name "Desk" \
    --mesh-gateway auto            # or --mesh-gateway 192.168.1.42 (the lamp's address)
```

1. The player asks the lamp which mesh it is in, then asks to join. The log says
   `mesh … found through …: asked to join`.
2. In the app, admit it like a new lamp: it is listed as a pending join. The player is
   drawn as a fixture, with the welcome MAC it shows over wss.
3. From then on, controls sent to the mesh (brightness, uniforms, effects) reach it.
   Shared effects switch at their show-clock time, and its time base follows the mesh's
   show epoch.

It works with either engine. With `--engine firmware` (the voxel cube), relayed control
and shared effects go into the firmware's own effects layer. A shared effect is applied at
the frame boundary of its show-clock time. The mesh MAC is the TLS identity's device id,
the same one the app sees.

```sh
player_host --output artnet --artnet-layout <dir>/artnet_cube.tsv --artnet-bind 2.0.99.189 \
    --fx-fps 83 --mesh-gateway auto
```

Its mesh key and state live in `--mesh-state-dir`. The default is `<state-dir>/mesh`:
`~/.splanc-player/mesh` with the firmware engine. Keep that directory to stay admitted
across restarts. With `auto`, the player uses the first lamp
that answers, and looks for another one if that lamp is silent for 15 s.

The lamp needs firmware with the IP leg (this change, or later). Nothing needs to be set on
it: the leg is on by default, accepts at most 2 hosts, and lets in only frames of its own
mesh. The console command `MESH IP off` turns it off.

## What is supported

The effects layer is `pi/player_rs/src/fx.rs`. These are served:

- Mapping and LED counting (the shared session core).
- `submit_map`, including sparse maps. Unmapped LEDs get positions interpolated
  from their neighbours, as on the device.
- `upload_chunk` reassembly. The app splits any frame over 4 KB this way.
- On one deck: `submit_effect`, `set_effect`, `set_uniforms` (with
  `control_ack`), `get_effect_uniforms` and `list_effects`.
- Output brightness.
- Shared time (`time_sync_ping`, `set_time_base`) and the output latency offset.

Not served yet. The welcome's feature list leaves these out, so the app doesn't
offer them:

- Deck B and crossfades.
- Keypoints.
- Textures and video input.
- Topology (`led.seg` / `led.s` / `led.branch` read as "none").
- The stored-map dump back to the phone (`stored_map`).
- Per-fixture room poses (the room box is the map's own box).
- Perf reports and the FX debugger.

Uniform values are not saved. After a restart the effect starts from its
manifest defaults.

## Voxel cubes over Art-Net (the firmware engine)

A volumetric display (a 20×20×20 voxel cube fed by two GICO-6612PRO Art-Net
controllers, each carrying half of its Z slices) runs on `player_host` with
the layout output and the firmware engine:

```sh
bazel build -c opt //pi/player_rs:player_host
bazel-bin/pi/player_rs/player_host --output artnet --artnet-layout pi/player_rs/artnet_cube.tsv \
  --artnet-bind 2.0.99.189 --fx-fps 83
```

**The layout file** (`pi/player_rs/artnet_cube.tsv`; format in
`pi/player_rs/src/artnet_cube.rs`) has one row per controller: address, port,
cube size, the cube's offset in a world voxel grid, the Z slices it carries
(`start:stop:step`) and the cube's axis orientation (`Y,X,-Z`), plus an optional
base universe. The player's LEDs are the world grid, `i = (z·H + y)·W + x`.
Each controller gets its slices as layers, row-major RGB, 170 pixels per
ArtDmx universe (sequence 0) from its base universe, then an ArtSync. The bytes
match the volumetric-display sender (`vd-prod`) and the earlier
`player --output artnet` this replaces; `//pi/player_rs:artnet_cube_test` checks
that against the old code, compiled in as a frozen oracle. If the `--artnet-bind`
address is not up yet (at login), the bind is retried each frame.

**The firmware engine** (`--engine firmware`, `pi/player_rs/src/firmware_fx.rs`)
links the device's `firmware/player_app/ffi.rs` at a host capacity profile
(64Ki LEDs, a 16 MiB FX arena and 1 MiB effects; `led_caps.bzl`) and drives it
the way the device's render loop does. Every client frame goes to it, so it
serves what the device's effects layer serves and `fx.rs` does not: both decks
and crossfades, keypoints, textures, uniform commits, the stored-map dump,
fixture poses, `apply_at` scheduling and the agent manifest
(`/.well-known/splanc.json`). With a layout, the voxel map is seeded at start
(`voxels-WxHxD-<pitch>mm-yup`, +Y up), so effects run with no capture. The
loop-task services the device also runs (lamp power, kiosk, schedules, the wall
clock, the effect store, the FX debugger, the live mailbox) are not driven on a
host, and the welcome leaves them out (`lm_host_player` in `ffi.rs`).

Its defaults follow the device: WSS on port 443 (`--serve-port` to change), the
name `splanc-player`, and an `_splanc._tcp` mDNS advert through `dns-sd` on
macOS. Its TLS identity (key, certificate and device id) persists in
`--state-dir`, default `~/.splanc-player`, so the app's trust survives
restarts. Effects and the map are not persisted: the app or agent redeploys
the effect after a restart. Every 5 s it logs the frame rate and the render
and send times.

## UDP control: OSC and the console

`player_host` listens on the UDP ports the ESP32 player firmware listens on,
with either engine (`pi/player_rs/src/udp_control.rs`):

```sh
bazel build -c opt //pi/player_rs:player_host
bazel-bin/pi/player_rs/player_host --output artnet --artnet-layout pi/player_rs/artnet_cube.tsv \
  --artnet-bind 2.0.99.189 --fx-fps 83 --osc-port 9000 --console-port 9001
```

(`--osc-port 9000 --console-port 9001` are the defaults; they are spelled out
here.) If another process already has a port, the player logs it and runs on
without that listener, as the firmware's `osc_task` does. Run several players
on one host with different ports.

**OSC on udp/9000.** The firmware's native OSC input (FUG-121). Each datagram
sets uniforms of the **active effect** as it arrives, so the next frame's
`update()` reads it:

- With `--engine firmware` the datagram goes to the device's own
  `lm_osc_ingest` (ffi.rs) under the engine lock, which is what the device's
  lwIP build does under `player_mutex`. It writes the visible deck (both decks
  when they hold the same effect). With `--engine host`, `fx.rs` runs the same
  parser and name table (`//firmware/osc`) against its one deck.
- The address is the uniform's name: `/<name>` with k float args writes
  components `0..k`. A mat4 is 16 floats, column-major (`/p1g ,ffffffffffffffff`),
  a vec4 4 (`/scode ,ffff`), a float 1 (`/mode ,f`). Parts work too:
  `/<name>/x|y|z|w` or `/<name>/<i>` writes from that component, and
  `/<name>/<c>/<r>` writes one matrix element. Integer args are taken as floats.
  An unknown name writes nothing. The full table is in
  `firmware/osc/src/lib.rs`.
- One message per datagram is the convention. A bundle is also accepted
  (its messages are applied in order), as on the device.
- An empty datagram, or one larger than 1472 bytes (one Ethernet MTU, the
  firmware's `kOscRxCap`), is dropped.
- The last sender is remembered. OSC the player sends goes back to it from
  udp/9000, as on the device. No host component sends OSC today: the only
  firmware sender is the P4's Vive tracker module (`/lh/pose`,
  `/lh/fixture_pose`), which needs the tracker wired to a P4.
- Every 5 s the firmware engine's stats line adds
  `osc N datagrams M writes` for the window. M is lower than N when messages
  name no uniform of the active effect, or when no effect is active.

The two applied paths on the device differ. The lwIP build applies each
datagram on arrival (`lm_osc_ingest`), and the netstack build stashes it in a
latest-value-per-address mailbox that the next frame drains (`lm_osc_post` and
`lm_osc_drain`). The host does what the lwIP build does. A host has real
sockets and threads, so it doesn't need the mailbox, and the mailbox's 12
entries hold three mat4 updates (4 entries each) per frame, not four.

`//pi/player_rs:host_udp_test` sends the hand-tracking demo's load over a real
socket while the render loop runs at 83 fps: four mat4 uniforms at 40 Hz plus
`/mode` and `/scode`. It checks that every update is applied once, within one
40 Hz period of being sent (p99), that the effect ends with the last values
sent, and that the render loop keeps its frame rate.

**The console on udp/9001.** Any datagram to the console port subscribes its
sender (address and source port) to the player's log for two minutes. Send
another datagram to stay subscribed. Each log line goes to the subscriber as
one plain-text datagram from udp/9001, as `netstack_log_send` does on the
device. A later sender replaces the earlier one. To watch the log from another
machine:

```sh
python3 -c 'import socket,sys; s=socket.socket(2,2); s.sendto(b"", (sys.argv[1], 9001))
while True: print(s.recv(2048).decode(), end="")' <player-host-ip>
```

**What the firmware listens on, and what the host does with it:**

| Firmware (UDP)                                                | On the host                                                                                                                                                       |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OSC in, udp/9000 (all builds)                                 | Served (above).                                                                                                                                                   |
| OSC out to the last sender, from udp/9000                     | Served (`OscServer::send`). Nothing on a host sends OSC yet; the P4 tracker module is the only firmware sender.                                                   |
| Console, udp/9001 (netstack build, P4 via the C6)             | Served (above).                                                                                                                                                   |
| Module-claimed OSC addresses (`/lh/...`, the P4 tracker)      | Not served. The tracker module drives a Vive tracker on the P4's USB; a host has no module hooks. These addresses fall through to the uniforms and match nothing. |
| mDNS responder, udp/5353                                      | Not ported. macOS's mDNSResponder owns udp/5353; the firmware engine registers `_splanc._tcp` through `dns-sd` instead (`--no-mdns` to skip).                     |
| SNTP client replies (its own ephemeral port)                  | Not ported. It is a client, not a listener; the host's OS keeps its clock, and the wall clock is not driven on a host.                                            |
| DHCP client, udp/68                                           | Not ported. The OS does it.                                                                                                                                       |
| `/probe` budget-probe timestamps (`LM_CTRL_TRACE` builds)     | Not ported. HITL instrumentation of the netstack's receive path; a `/probe` message is plain OSC here and sets nothing.                                           |
| The C6 relay forwarding udp/9000 to the P4 (`relay_main.cpp`) | Not applicable. The host is the player, not a front end.                                                                                                          |

The firmware's other UDP traffic is outgoing (DDP and Art-Net to WLED boards in
`//firmware/netout`, which the host's own outputs cover). The mesh runs on
802.11 frames, not UDP.

## Virtual LED wall: map a screen from the phone app

`//pi/player_rs:wall` turns a laptop screen into a fixture the installed phone
app adds by address, with no LED hardware:

```sh
bazel run //pi/player_rs:wall -- --leds 400
```

It runs `player_host` with no LED output (`--output null`) and has it serve the
built web app's virtual wall (`web/wall.html`) on its own WSS port
(`--web-root`). It prints the two URLs and a QR code:

1. **On the laptop**, open `https://localhost:8443/wall.html`, accept the
   certificate warning, and press **Fullscreen**. The wall idles (dim dots)
   until the phone starts mapping.
2. **On the phone**, in the Splanc app: **Device** tab → link icon (_Enter
   address manually_) → **Enter address** (the Wi-Fi fields can stay empty) →
   `wss://<laptop IP>:8443`. The app shows its "trust the certificate" card the
   first time, as for a real player; its popup lands on the player's trust page,
   which hands the app back. Scanning the printed QR code opens that trust page
   directly instead.
3. **Map it**: LED count = the `--leds` value, point the camera at the wall,
   capture and solve as usual.

How it works. The player is the real session core, so the phone sees an
ordinary fixture: `start_mapping` sets the code book and stamps the pattern
epoch on the player's clock. The wall page is a second client of the same
player. Loaded from the player's origin, it connects same-origin to
`wss://localhost:8443/ws` with the certificate the browser already accepted.
It syncs to the player clock (`time_sync`), polls `get_pattern` for the code
book and epoch, and renders every frame itself with the WASM hue-code kernel at
the display's refresh rate. Nothing is streamed over the network, so frame
timing is the browser's vsync on the player's clock, as on a real fixture.

Notes:

- A firewall prompt on the Mac must allow incoming connections for
  `player_host`. The phone and the laptop must be on the same network.
- The wall's own flags still work: `wall.html?cols=20&dot=0.5`, and
  `?url=wss://host:port/ws` points a wall page served elsewhere (e.g.
  `bazel run //web:serve`) at any control plane, as before.
- Only mapping is rendered: LED counting, effects and brightness from the app
  reach the player but do not show on the wall.
- Any `player_host` flag passes through (`--serve-port`, `--name`, …). Giving an
  `--output` drives real LEDs too, in step with the wall.
- Every Pi and host player now answers a plain `https://<player>/` with the
  trust page (it posts `ledmapper-cert-ok` back to the app's popup, like the
  netstack firmware) instead of an empty response.

Headless check: `bazel run //pi/player_rs:wall_smoke` starts the wall player,
opens the wall in headless Chromium and starts a mapping from a second client
(standing in for the phone). It checks that the canvas, sampled at every LED
centre, matches the kernel's colours for one frame of the cycle, and that this
frame is the one the player's clock has due.

## Testing

- Art-Net cube output: `bazel test //pi/player_rs:artnet_cube_test` (byte-exact
  against the earlier sender, on packet lists and real UDP sockets). The
  firmware engine end to end: `bazel test //pi/player_rs:firmware_fx_test`.
- OSC and the console: `bazel test //pi/player_rs:host_udp_test` (the 40 Hz
  four-mat4 load into the firmware engine over UDP; above), plus the
  listener and host-engine OSC unit tests in `player_rs_test`.
- Unit tests: `bazel test //pi/player_rs:player_rs_test`. These cover the DDP and
  Art-Net packet formats, output specs and pixel layout, and the effects layer
  end to end with a real compiled shader (map, chunked upload, uniforms,
  uniforms manifest, restore), plus time sync, the time base (effect time and
  `dt`) and the output latency offset.
- Live smoke test, no hardware needed: `pi/player_rs/tools/smoke_host.py` (usage
  in its header). It runs the real binary, connects over real WSS and checks the
  DDP pixels that come out.

## Handoff: where this stands (2026-11-11)

It was written and tested in the Linux dev container, then run on a Mac:

- **Built on macOS.** `bazel build //pi/player_rs:player_host` and
  `bazel test //pi/player_rs:player_rs_test` pass. The smoke test has not been
  run on the Mac yet.
- **One WLED board, wired.** It drove a WLED 16.0.1 board with 1680 LEDs (4 × 420)
  over DDP on a wired interface: `--output ddp://<board> --leds 1680`. WLED
  switched to DDP realtime mode with no configuration beyond _Receive UDP
  realtime_.
- **The phone app.** The app connected over WSS after the browser accepted the
  certificate, and the setup was reported working. The first run hit Chrome's
  non-bypassable `ERR_SSL_KEY_USAGE_INCOMPATIBLE`, because the self-signed cert
  was built as a CA (key usage `keyCertSign` / `cRLSign` only). It is now an
  end-entity cert with `digitalSignature` (`server.rs`, `self_signed_config`).
  This fixes the Pi player too. After you accept the warning, the browser
  showed `ERR_EMPTY_RESPONSE`, because the player only answered WebSocket
  upgrades. It now serves the trust page there (see "Virtual LED wall").

Next steps:

1. Run the smoke test on the Mac.
2. Check that a full mapping capture decodes cleanly over the network. Network
   latency is the least tested part.
3. **Effects.** Push an effect from the library and compare it with the preview.
4. **Several boards.** Either run one `player_host` per board on different
   `--serve-port`s (each is its own fixture in the app), or split one fixture
   across boards with `#N` counts.
5. **Open choices.** Whether to add deck B and crossfades (port them from
   `firmware/player_app/ffi.rs`), sACN/E1.31 output, mDNS advertising so the app
   finds the player without typing an address, and a launchd plist so it starts
   at login.
