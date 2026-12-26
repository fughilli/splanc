# hitl-rig-mac-2: bench dashboard and station keeper

Sources for two services that run on the second Mac HITL bench (2 iPhones, 2
Motorolas, 4 ESP32-C6, a 250-LED COIL lamp). Until now they lived only in the
bench's host flake (`~/.config/nix-darwin`, not in git); this is the copy of
record. The host flake (with the bench's device catalog, which carries device
serials and stays off this public repo) points at these directories.

## dashboard/

The bench's own display shows rig status and live video of each phone screen.

- `server.py` polls the reservation daemon and the devices (read-only) and serves
  `127.0.0.1:8090`: `/api/state`, and an MJPEG stream per phone at
  `/stream/<name>`. Each stream reports its `viewers`.
- `index.html` is the page. It reopens a phone's stream when `/api/state` says
  nobody is watching it (`viewers: 0`), which covers WebKit dropping streams in a
  long-lived window.
- `kiosk.swift` is the borderless WebKit window. It turns off WebKit's
  inactive-window throttling and App Nap, since the window is never focused.
- `androidcap.swift` (adb screenrecord) and `ioscap.swift` (CoreMediaIO screen
  capture over USB) feed the phone video.

Build the Swift helpers with Xcode's swiftc
(`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`):

```sh
swiftc -O -o ~/.local/bin/hitl-kiosk dashboard/kiosk.swift
swiftc -O -o ~/.local/bin/hitl-androidcap dashboard/androidcap.swift
swiftc -O -o ~/.local/bin/hitl-ioscap dashboard/ioscap.swift
```

Rebuilding `hitl-ioscap` changes its code hash, so macOS asks for Camera access
again on the bench display.

## station/

`station.py` keeps the bench lively and the COIL calm. Everything goes through
the reservation daemon, so it never collides with real work.

- **Idle COIL.** When no reservation holds the COIL, it takes the pin-only
  `coil` unit for a few seconds. `restore_map.py` puts the reference map back if a
  run left a different one on the player: it compares `map_id`s and uploads only
  on a mismatch, so flash isn't rewritten on every release. Then the agent CLI
  deploys `ambient.fx`, a slow breathing glow.
- **Demos.** Between 08:00 and 20:00, once the bench has been idle for 10
  minutes, it runs a short real-camera mapping journey every 20 minutes. The
  phone+COIL units take turns. Demos reserve at the lowest class as owner
  `station-demo` and stop as soon as anything else queues. Android demos use
  `demo_android.py` with `station_demo.json`, which skips the solve because the
  Motorolas report no IMU samples. iPhone demos use `//pi/hitl/phone:ios_reservation`
  and need an iOS build server that runs the bundled app (#733).

`--coil-player` is required: without `--players` the agent CLI targets every
player it has ever seen, and other lamps share the bench LAN.

The reference map (`coil_reference.binpb`, a `MappingBundle` exported by the app)
is kept on the bench next to these files; it isn't checked in.

Logs: `~/Library/Logs/hitl-station.jsonl` (actions) and
`hitl-station-demo.log` (demo output).
