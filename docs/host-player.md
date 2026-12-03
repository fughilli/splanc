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
| `--state-dir DIR`         | Where the map, effect and committed uniforms are saved (`""`: memory only). Default `~/Library/Application Support/Splanc/player_host/<port>` on macOS, `~/.local/state/splanc/player_host/<port>` on Linux.                 |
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
4. Push effects from the Effects tab. The map, the active effect and its
   committed uniforms are saved to the state directory (`map.pb`, `effect.pb`,
   `fx_sel.pb`, with the same rules as the firmware engine; see
   [Resume after a restart](#resume-after-a-restart)) and come back after a
   restart.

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
- Perf reports, the FX debugger and OSC.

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
restarts. Every 5 s it logs the frame rate and the render and send times.

### Resume after a restart

Like a fixture after a power cycle, the player comes back showing the effect it
was running. It keeps what the device keeps in littlefs, under
`<state-dir>/fx`, and replays it before the first frame renders, so there is
no dark gap and no flash of a default:

| What                              | Saved when                                                                                       | File                |
| --------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------- |
| The deck-A effect                 | an effect is deployed onto deck A (this clears the saved uniforms of the old one)                | `fx.pb`             |
| Its selection and uniforms        | the latest `set_effect`, or `set_uniforms` unless `commit: false`, once controls are quiet 1.5 s | `fx_sel.pb`         |
| A committed keypoint blend        | its target, as uniforms, through the same 1.5 s save                                             | `fx_sel.pb`         |
| Keypoints                         | saved or deleted                                                                                 | `kp_<effect>.<n>`   |
| The map and topology the app sent | accepted (a new map clears the topology)                                                         | `map.pb`, `topo.pb` |
| The fixture pose                  | set, unless `commit: false`                                                                      | `pose.pb`           |
| Colour correction                 | committed                                                                                        | `cc.pb`             |

As on the device, the output brightness, uncommitted (live-preview) uniforms,
deck B, the crossfade and the shared time base are not kept: a restart comes
back at full brightness with the last committed look. Effect time restarts at 0.

The voxel map seeded from `--artnet-layout` is never saved. A map the app sends
replaces it and is saved with the layout's map id; after a restart it is used
only while the layout is the same. Change the layout file and the layout's map
wins, and the stale app map is dropped.

Every file is written to a temp file, fsync'd and renamed, and carries a
checksum. A corrupt or unreadable file is logged and skipped, and the player
still starts. `--state-dir ""` keeps everything in memory only.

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
