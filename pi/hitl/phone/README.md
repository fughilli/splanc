# Phone-in-the-loop HITL station

Drive the web/PWA app through the basic user journeys — **scan/connect a device,
initiate mapping, configure gamma/hardware** — with a phone (emulator now; real phone
and gantry later) in the loop, over a WebSocket, against either a **mock** device or a
**real ESP32-C6** on the HITL rig. Journeys are declarative data, so new ones are JSON,
not code.

This exists to debug the pairing/connection/mapping flow end to end and, later, to
hill-climb the autoexposure / blob-detector tuner against a known physical fixture.

## Quickstart

```sh
# Device-free smoke: app-driver loop + virtual BLE, no backend (CI-friendly)
bazel run //pi/hitl/phone:phone_e2e -- --browser --journeys smoke

# Connect + config against a self-contained mock device (no rig)
bazel run //pi/hitl/phone:phone_e2e -- --browser --mock-device --journeys smoke,config

# Deep mapping: drive the REAL capture screen — synthetic camera → real detector →
# real decoder (mapping_capture), plus the real VIO solve with synthetic IMU (mapping_solve)
bazel run //pi/hitl/phone:phone_e2e -- --browser --mock-device --journeys mapping_capture,mapping_solve

# A mid-capture code renegotiation (the alphabet / exposure servos' configure: a new
# code book from a restamped epoch) must not stop decoding. The mock device, like the
# C6/P4 firmware, advertises hue code v2 (hue_stagger_pilot) and answers configure.
# PHONE_CPU_THROTTLE=<rate> slows the headless page (CDP) to emulate a slow phone.
PHONE_CPU_THROTTLE=12 bazel run //pi/hitl/phone:phone_e2e_mock -- --browser --mock-device --journeys mapping_capture,mapping_renegotiate

# Hands-free Calibrate IMU: a synthetic tilting fixture + fake IMU through the real
# capture screen, registration, auto-capture and write-back (+ the drop-mid-write
# variant: pending on the phone, pushed on the automatic reconnect). Device-free.
bazel run //pi/hitl/phone:phone_e2e_mock -- --browser --mock-device --journeys imu_calibrate,imu_calibrate_reconnect

# Connect + config against a REAL ESP32-C6 on the rig (reserve+flash+provision+forward)
HITL_OWNER=you bazel run //pi/hitl/phone:phone_e2e -- \
    --browser --reservation --hitl-server http://hitl-rig-2:8087 --journeys config
```

Lanes: `--browser` (headless Chromium, works today) · `--android` (emulator PWA, WIP).
Backends: `--mock-device` · `--reservation` (rig C6) · `--device-ws wss://…` (any reachable device).

## How it works

The app is loaded with `?driver=<ws-url>`; that guarded, dynamic-imported seam
(`web/src/driver/`, mirrors the shipped `?demo=` seam — zero production cost) connects
BACK to this station and turns our JSON commands into calls on the EXACT production
functions a user's taps invoke (`appState.connect`, `provisionViaBle`,
`client.startMapping/stopMapping/setHardwareConfig/setColorCorrection`, `router.navigate`),
streaming app-state transitions + milestones back. So we drive the real journeys and
assert on the app's real replies.

Hardware is substituted behind the same guard so journeys run with no radio / no camera:

- **Virtual BLE** (`web/src/net/virtualBle.ts`) — a software Improv peripheral answers
  the provisioning RPC in-app (swapped in at `requestImprovDevice`).
- **Synthetic camera** (`web/src/xr/syntheticCaptureSource.ts`) — renders the known
  fixture's LEDs projected on a camera arc, coloured with the real hue-code, into a
  reduced frame the real detector + decoder consume (reuses the `pipeline_synthetic`
  infra: `geom/pinhole` + `code/gray`). It also emits a **synthetic IMU** stream — body-frame
  angular velocity + specific force `Rᵀ·(a_world − g)` derived from the same pose arc (a port
  of the solver's own `synth.rs`), stamped in the frames' clock — so the real visual-**inertial**
  solver can recover scale. Two journeys drive the real `/capture` screen with this source:
  `mapping_capture` (`openCapture` + `awaitDecode`) asserts the real decoder recovers every LED
  id; `mapping_solve` (`openCapture` + `finishCapture`) runs the real on-device VIO solve and
  asserts a solved map (LED positions recovered, ≥ half the fixture) — both end to end through
  the app, not the mapping RPC. `finishCapture` is timeout-bounded so a bad solve fails cleanly
  rather than hanging. The solver deployment (`//solver:solver_web` — wasm + worker) is served at
  `/solver/` in this lane, as the Pi server does, so the on-device solve path can load.

Station pieces (`pi/hitl/phone/`): `driver_server.py` (WS control channel + async
driving API), `journey_runner.py` (runs the JSON journeys), `mock_device.py` (proto
`proto_wire` mock backend), `reservation_backend.py` (real rig C6), `launcher.py`
(headless Chromium / Android emulator), `phone_e2e.py` (the runner).

## Android lane (Nix-provided SDK)

The Android tools come from the Bazel-pinned nixpkgs — no manual Android SDK install:

- **`adb` / platform-tools** — `@android_tools` (`//pi/hitl/phone:adb`). Cross-platform;
  builds + runs on both aarch64 and x86-64.
- **Emulator + Google-APIs system image** — the `@android_emulator` composed SDK
  (`//pi/hitl/phone:android_emulator`), from `pi/hitl/phone/nix/android-emulator.nix`.
  Supported on **macOS (Intel + Apple Silicon)** and **Linux (x86_64 + aarch64)**:

  - macOS (Apple Silicon + Intel) + linux-x86_64 use **nixpkgs' upstream** androidenv emulator —
    **no pinning, nothing to maintain**. These are the stations to use.
  - **linux-aarch64 is discontinued upstream** (checked 2026-09). nixpkgs and dl.google.com ship
    no aarch64-Linux emulator; its only public source was Google's CI (`aosp-emu-master-dev`),
    which is now **frozen** — last green build `13278466` (2025-03-28), and even that build's zip
    has been garbage-collected (confirmed: the grid download 404s). No successor branch publishes
    a `linux_aarch64` target. So there is **nothing live to pin**. The custom derivation +
    fetch machinery remain in `android-emulator.nix` (verified reachable) in case Google
    republishes, but today an arm64-**Linux** station (Asahi / arm cloud) can only get the
    emulator by building it from source. **Just use a macOS or linux-x86_64 station instead.**

  The nix file picks a **native-ABI** system image per host (arm64-v8a on ARM, x86_64 on
  x86_64). Tagged `manual` (a multi-GB SDK download only this lane needs), so it stays out of
  `bazel build //...`; build it explicitly. **Acceleration needs the host hypervisor** —
  Hypervisor.framework on macOS, `/dev/kvm` on Linux.

On the station:

```sh
export ANDROID_SDK_ROOT="$(bazel build //pi/hitl/phone:android_emulator \
    --show_result=1 2>&1 | awk '/android_emulator/{print $NF}')/libexec/android-sdk"
bazel run //pi/hitl/phone:phone_e2e -- --android --mock-device --journeys smoke,config
```

`launcher.py` creates the AVD from the bundled system image, boots the emulator headless,
serves the built app, and opens it in the emulator's browser at
`http://10.0.2.2:<port>/?driver=…` (10.0.2.2 is the emulator's host-loopback alias; the
mock/rig device URL is rewritten to it too). Status: the Nix tools + lane are wired; adb
builds + runs on aarch64 here, and the emulator SDK builds on macOS/linux-x86_64 (this
aarch64-linux CI container has no upstream emulator, so its target is correctly skipped).
Booting the emulator + running the journeys is for a station with a hypervisor — an
Apple-silicon Mac, or a linux-x86_64 box with `/dev/kvm`.

## Real-BLE lane (Bumble software peripheral)

By default the driver swaps a virtual Improv/player peripheral in behind the guard (CI +
browser lane). The **real-BLE lane** instead has the app pair over the actual OS BLE stack with
a **software Improv peripheral** — the same GATT service a real ESP32-C6 advertises — so we
exercise real pairing/provisioning, not the app-seam mock.

- **`ble_peripheral.py`** — a [Bumble](https://github.com/google/bumble) Improv GATT server
  (`//pi/hitl/phone:ble_peripheral`). Mirrors `web/src/net/improv.ts` (UUIDs + wire) and the
  mock's behaviour: on a wifi-settings RPC it answers on RPC_RESULT with a redirect URL (e.g.
  the rig-forwarded C6 endpoint) and steps CURRENT_STATE → PROVISIONED, so real BLE
  provisioning hands off to a real device connection.
- **`ble_peripheral_test`** — a Bumble **central** drives the full Improv handshake against the
  peripheral over a Bumble LocalLink: two complete BLE stacks (LL/L2CAP/ATT/GATT), **no radio,
  no emulator**. Verified in-container (incl. MTU negotiation + the Improv error path), so the
  peripheral's protocol is proven without a hypervisor.
- **App toggle:** load the app with `?driver=…&ble=real` — the improv/bleTransport swap points
  fall through to real Web Bluetooth instead of the virtual mock (`driverUsesVirtualBle()`).
- **On a hypervisor station:** point the Android emulator at its Netsim controller and run
  `bazel run //pi/hitl/phone:ble_peripheral_server -- --transport android-netsim --redirect
http://<c6-ip>/`. The emulator's guest BLE stack then discovers the peripheral. (Other
  transports: `hci-socket:0` for a host BlueZ adapter, `tcp-client:HOST:PORT` for RootCanal.)

**Station-only spike (not verified here):** whether emulator-Chrome's Web Bluetooth _chooser_
can be driven under automation over Netsim is the remaining unknown (there's no user gesture in
a headless run) — it needs a hypervisor host to try, and may require Chrome
auto-accept-Bluetooth flags or a thin Capacitor-Android wrapper. The peripheral + protocol (the
hard, portable part) are done and CI-tested; the emulator boot + chooser is the station step.

## Real-Android bench device prep (amd-rig `android-phone` unit)

The physical real-phone unit is a **Samsung Galaxy A11 (SM-A115U)**, adb serial
`R95N90G5WSB`, attached to **amd-rig** and handed out as the reservable `android-phone` unit
(`reserve/catalog-phone.json`). The harness reaches it through amd-rig's **host adb server**
(net-host, authorized once with the bench key at `/var/lib/hitl-phone/adb/adbkey`) — so
`adb -s R95N90G5WSB …` works from a reservation or straight from an amd-rig root shell.

**One-time setup (persisted on the device/host, never committed):** USB debugging on; the bench
adb key accepted on the phone; the screen-lock PIN + Wi-Fi PSKs are supplied via env at runtime.
After a reboot the phone sits at the FBE lock screen — unlock over adb with:

```sh
adb -s R95N90G5WSB shell input keyevent KEYCODE_WAKEUP
adb -s R95N90G5WSB shell input swipe 360 1400 360 400          # reveal the PIN pad
adb -s R95N90G5WSB shell input text "$PIN" && adb -s R95N90G5WSB shell input keyevent 66
adb -s R95N90G5WSB shell 'dumpsys window | grep mDreamingLockscreen'   # == false once unlocked
```

**Debloat (2026-09-22).** Stock OneUI ships a lot of idle cruft — background push/telemetry/sync
churn + RAM pressure on a 2 GB device, plus non-determinism (Play silently auto-updating Chrome
mid-campaign). We stripped it to a lean, reproducible bench. Everything below is **per-user and
reversible** — nothing touches `/system`:

- **Method:** `pm uninstall --user 0 <pkg>` (remove for user 0; undo with
  `pm install-existing --user 0 <pkg>`). For system-context services that respawn after that,
  also `pm disable-user --user 0 <pkg>` (undo with `pm enable <pkg>`). A factory reset restores all.
- **Removed (~61 pkgs, 298 → 237):** Samsung consumer apps (Internet/`sbrowser`, Notes, Galaxy
  Store, Themes, Samsung Free, Social, Cloud, Smart Switch/View, Stickers, Weather/`daemonapp`,
  dressroom, Calendar, Clock, Members, Device Care/`lool`); Google preloads (YouTube, Duo);
  idle telemetry/scanners (`diagmonagent`, `sdhms`, `cmh`, Digital Wellbeing/`forest`, `rubin`,
  Samsung Push Service/`spp.push`, billing, OTA/`wssyncmldm`); Google Assistant + hotword
  (`googlequicksearchbox`); and — **this device has no SIM and never will** — the whole Samsung
  telephony/IMS/VoLTE stack (dialer, incallui, telephonyui, imssettings, `sec.ims*`, `sec.epdg*`,
  carrier apps, messaging).
- **KEPT — do NOT remove:** Chrome, WebView, Bluetooth, Settings, the Samsung launcher, GMS/Play
  Services, the keyboard (`honeyboard`) — and the **AOSP telephony CORE** (`com.android.phone`,
  `com.android.server.telecom`, `com.android.providers.telephony`): uninstalling those triggers
  `"Phone keeps stopping"` boot-loops. GMS must stay too (Chrome/WebView/SafetyNet need it).
- **Play Store: frozen** (`pm disable-user --user 0 com.android.vending`), not removed — frees
  ~125 MB and, more importantly, **pins the browser** so Chrome/WebView don't shift under a test
  campaign. Update them by sideload instead:
  `adb install -r chrome-<ver>-arm64.apk` / `android-system-webview-<ver>.apk` (Google-signed
  APKs; verify with `adb shell dumpsys webviewupdate`). Thaw Play if ever needed with
  `pm enable com.android.vending`, update, then re-freeze.

Result: idle available RAM ~900 MB (was ~530 MB stock), no background telemetry/push. **On the
floor:** the resident ~1 GB that remains is the OneUI + full-GMS _system_ layer (`system_server`,
GMS ~286 MB, SystemUI, HALs, zygote) — not reachable by `pm uninstall`; a chunk of "used" is also
reclaimable page cache, and ~190 MB of the "2 GB" is firmware-reserved carveouts the kernel never
sees. Going below the ~1 GB floor needs root (freeze/strip GMS+Knox) or a minimal GSI reflash —
out of scope for this bench.

## Automated CI reps (scheduled HITL lane)

The Android journeys run **unattended** in the HITL CI lane as
`//pi/hitl/phone:android_journeys` (a `py_test`), so they accumulate regular reps on
real hardware the same way the rig DUT tests do. The test is the committed form of the
by-hand bench scenario: it **reserves a free unit of type `android-phone` on any rig**
(see _Which rig a phone lane runs on_ below), ships this
harness + the built web app + solver + the netstack flash bundle into the reservation
env, then in-env: `hitl-flash` the unit's C6 → `wire_provision_dut` it onto the rig's
network (**`amd-rig-ap`** on amd-rig; a deterministic DHCP IP, independent of the phone
chooser) → `join_wifi` the phone
onto the same AP → runs `phone_e2e --phone-target android-phone --ble-mode real` for
`connect,config,mapping_capture,mapping_renegotiate,mapping_solve`. The journey drives the **real Web
Bluetooth provision + cert-trust via adb/uiautomator taps**; because the C6 is already
wire-provisioned and reachable, a flaky OS Bluetooth chooser can't fail the rep
(`provision_ble` never raises). Everything runs in-env because the phone's adb server,
the served app + driver-WS (`adb reverse`), and the C6 are all co-located on amd-rig.

Run it by hand (from a tailnet-joined container):

```sh
bazel test //pi/hitl/phone:android_journeys           # any free android-phone unit, all journeys
bazel run  //pi/hitl/phone:android_journeys -- \
    --server http://amd-rig:8088 --journeys connect,config --no-flash   # pinned, c6-a's firmware
```

### Which rig a phone lane runs on

Both phone lanes (`android_journeys`, `ios_journeys` / `ios_reservation`) reserve by
unit **type** (`android-phone` / `ios-phone`, plus the caps `adb` / `ios-device` and
`real-ble`), not by unit name or server, across every rig in the pool
(`phone_pool.py`):

- the rigs tailnet discovery finds (tag `tag:splanc-hitl`, each probed on `:8087`):
  mac-mini (`ios-phone`, `ios-phone-2`), hitl-rig-mac-2 (`ios-16e`, `ios-15`, `android-qr`,
  `android-2m`), and any bench that joins later;
- plus the daemons discovery can't see, from `$HITL_EXTRA_SERVERS` (comma list;
  default `http://amd-rig:8088`, amd-rig's phone daemon; `none` for none).

The pick is the same capacity-aware, weighted-random pick the C6 tests use, so a free
phone anywhere wins over a queue. The `+coil` units (and other `pin_only` variants)
have their own types, so a lane never lands on one unpinned.

A unit can match by type and still not be able to run a lane, for reasons only its
session shows. The lane probes the reserved session and, when the unit can't run it,
releases it at once and tries the next rig:

- **iOS, real BLE**: the phone provisions the unit's C6 onto a Wi-Fi network both can
  reach, named by `HITL_WIFI_SSID`/`HITL_WIFI_PASS` in the session env (on a Mac, the
  daemon user's `~/.ssh/environment`; a `--wifi-ssid` overrides). A Mac with none
  can still run virtual-BLE journeys.
- **Android**: the harness needs a Linux rig container (`hitl-flash`, `/dev/ttyACM0`)
  and a network the phone and C6 share: the session's `HITL_WIFI_SSID`, else the
  rig's lab AP in `phone_pool.RIG_WIFI` (amd-rig → `amd-rig-ap`). A Mac session
  (hitl-rig-mac-2's Motorolas) is routed away from until the harness learns the
  darwin runner.
- **iOS, any mode**: the unit's iPhone must be on USB (`idevice_id -l`); an unplugged
  or powered-off iPhone is routed away from (a pin to it FAILS).

A problem with the unit's own phone (no UDID/serial in its env, iPhone off USB) first
tries a sibling unit of the same type on the same rig, since a rig can serve several
phones; a rig problem (no network, not a Linux container) leaves the rig at once.

#### A bench's own AP, and putting its phones on it

A Mac bench can run its own Wi-Fi AP, declared per host in its nix-darwin flake with
`hitl-darwin.nix`'s `benchAp` (`{ ssid; channel; advertise ? true; }`, WPA2 passphrase in
the root-only `/var/lib/hitl/bench-ap.psk`, never in the repo or the store). It is
bridged as `bridge100` with DHCP, so it looks to the phone lanes exactly like mac-mini's
Internet Sharing AP, and the same pf anchor keeps it off the LAN and the tailnet.
`advertise` puts `HITL_WIFI_SSID`/`HITL_WIFI_PASS` in the reservation env; leave it off
until the bench's phones are on the AP.

`ensure_phone_on_ap.py` puts a phone on its rig's AP, idempotently (it checks first):

```sh
# in a reserved phone unit's session (HITL_WIFI_SSID/PASS from the rig):
python3 ensure_phone_on_ap.py --ensure --forget <home SSID>
```

On Android it joins over adb (falling back to the Settings UI) and forgets the home
network; android_journeys' Wi-Fi step goes through it. iOS can't be joined from the
command line: join the iPhone by hand once and turn Auto-Join off for the home network.

When no rig is left, the lane FAILS and names each rig's reason; it never skips.
Pins are for debugging and are never routed away from: `--server` /
`$HITL_IOS_SERVER` / `$HITL_ANDROID_SERVER` / `$HITL_SERVER` pin a daemon, and
`--unit` / `$HITL_IOS_UNIT` / `$HITL_ANDROID_UNIT` / `$HITL_DEVICE` pin a unit by
name (e.g. `ios-16e+coil`).

**When it runs in the lane** (`.github/workflows/hitl.yaml`). The test is tagged
`hitl_android` (NOT `hitl`), so the gating pool query `attr(tags, "\bhitl\b", …)` does
**not** pick it up — there are only a few Android units, and running it on every PR
would bottleneck the whole fleet behind them. Instead:

- **Scheduled 6h run (the Mac-cron `workflow_dispatch`): ALWAYS.** This is where the
  regular reps come from — every scheduled HITL run exercises the Android journeys.
- **PRs / pushes: OPT-IN only**, when the change plausibly affects the phone/BLE path.
  Three ways to opt in (any one triggers it):
  1. a **path match** (auto) — the change touches `pi/hitl/phone/**`,
     `firmware/player_app/**`, `firmware/netstack/**`, `firmware/blehost/**`,
     `web/src/net/**`, `web/src/driver/**`, `web/src/ui/screens/{deviceSheet,addDevice}.ts`,
     or the amd-rig phone/AP nix + `catalog-phone.json`;
  2. the **`hitl-android` label** on the PR; or
  3. a **`[hitl-android]` tag** in the PR body or the head commit message.

**Convention for contributors/agents:** if you judge your change may have impacted the
phone / BLE / Improv / netstack-BLE / Capacitor path and the path globs above wouldn't
catch it, **request a run** by adding the `hitl-android` label (or a `[hitl-android]`
tag). Deliberate and discoverable — not automatic on every PR, and not forgotten.

**Device-prep the owner must do once (never committed):** everything in _Real-Android
bench device prep_ above, plus set **`secrets.HITL_ANDROID_PIN`** in the GitHub `HITL`
environment (the phone's screen-lock PIN) so the in-env run can unlock the phone
unattended. If that secret is unset the run falls back to a swipe-only unlock, which
only works if the phone has no secure lock. The bench phone should also be left on the
app's onboarding screen with Chrome installed and `amd-rig-ap` a known/saved network
(the harness re-joins it each run via the Settings UI, but a saved network is more
reliable). The amd-rig controlled AP (`amd-rig-ap` / `amd-rig-provision`, ch1) and its
intra-BSS forwarding are deployed by `nix/hitl-amd-ap.nix`.

## Journey format (`journeys/*.json`)

Declarative, Maestro-inspired but over our semantic protocol (not DOM selectors):

```json
{
  "name": "config",
  "inputs": { "gpio": 8, "colorOrder": "GRB" },
  "steps": [
    { "runFlow": "connect" },
    {
      "do": "setHardwareConfig",
      "with": { "channel": 0, "gpio": "${gpio}", "colorOrder": "${colorOrder}", "commit": true },
      "expect": { "channels": "nonempty" }
    },
    { "do": "setColorCorrection", "with": { "gamma": [2.2, 2.2, 2.2], "commit": true } }
  ]
}
```

- Step kinds: `{"do"|"query": <method>, "with": {...}, "expect": {...}, "as": name}`,
  `{"await": "connected"|"milestone:<name>"|"state:<s>"}`, `{"runFlow": "<journey>"}`.
- `${var}` interpolates from `inputs` + runtime context (`device_ws`, `ssid`, `led_count`);
  an exact `"${var}"` preserves the value's type.
- Expect DSL: `present` · `nonempty` · `{equals}` · `{contains}`, dotted paths into replies.

App-driver methods (`web/src/driver/harness.ts`): commands `navigate`, `connect`,
`provisionBle`, `connectBle`, `startMapping`, `stopMapping`, `openCapture`, `captureStats`,
`awaitDecode`, `finishCapture`, `setHardwareConfig`, `getHardwareConfig`, `setColorCorrection`;
queries `appState`, `welcome`, `store`; events `ready`, `state`, `milestone`
(`mapping_started`/`result_ready`/`decoded`/`map_solved`/`hardware_config_state`), `error`.

`startMapping`/`stopMapping` drive the mapping RPCs directly; the capture commands go a level
deeper against the REAL capture screen (it auto-runs the app's own start-mapping and feeds the
synthetic camera through the real detector + decoder): `openCapture` navigates to it,
`captureStats`/`awaitDecode` read live decode health and block until all LED ids are recovered
(returns `{ ids, total, tracks, observations }`), and `finishCapture` ends the sweep and runs
the VIO solve, returning `{ mapId, ledCount, solved }` (timeout-bounded — see the note above).

`openCapture` with `diffuse: true` runs the capture in diffuse mode (for a diffused fixture,
without persisting the app's diffuse pref). `openCapture` with `camera: "real"` swaps the
synthetic scene for the phone's own camera, for
a bench phone physically aimed at a real fixture (the hitl-rig-mac-2 tripods around the
COIL). The `mapping_real` journey uses it: connect to the fixture (`--device-ws
wss://<fixture>/ws`), capture with the real camera, require `min_ids` decoded ids, then
finish and solve. A tripod phone doesn't move, so the decode is what it measures; the solve
needs camera motion and is reported, not asserted. The app needs camera permission on the
phone (a one-time on-device prompt).

## iOS Simulator with real BLE (mac-mini `ios-sim` unit)

The iOS Simulator has no Bluetooth of its own. The `ios-sim` unit gives it the Mac's
**built-in** radio through [ImpossiBLE](https://github.com/mickeyl/ImpossiBLE) (MIT):

- a small Objective-C **shim** inside the simulated app swizzles `CBCentralManager` /
  `CBPeripheral` and sends every call as JSON over the Unix socket `/tmp/impossible.sock`;
- the **provider**, the menu-bar app `ImpossiBLE-Mac` in Passthrough mode, replays them
  on the Mac's own CoreBluetooth and sends the results back.

So the Capacitor app runs `ble=real` in the Simulator exactly as on an iPhone: it
scans, provisions the unit's real C6 (`c6-e`) over Improv, and then connects to it over
wss on the bench AP (`mac-mini-hitl`; the Simulator shares the Mac's network).

**How the pieces fit:**

| Piece                                                                               | Where                                                                                                                     | Runs as                    |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| provider `~/Applications/ImpossiBLE-Mac.app`                                        | launchd agent `org.nixos.impossible-ble` (`hitl-darwin.nix`, Aqua session only)                                           | the iOS build user (kevin) |
| shim `~/Library/Application Support/splanc-hitl/impossible/libImpossiBLE-sim.dylib` | injected at launch by `ios_build_server`'s `sim-launch` (`&sim_ble=impossible` sets `SIMCTL_CHILD_DYLD_INSERT_LIBRARIES`) | inside the simulated app   |
| simulator `hitl-ios-sim` (iPhone 17, iOS 27)                                        | the build user's CoreSimulator set; `HITL_IOS_SIM_UDID` in the catalog                                                    | the build server (kevin)   |

The shim is **never linked** into `dev.splanc.app`: it is injected into one simulator
launch, so no device, TestFlight or App Store build can carry it. The provider must run
in the build user's **login (GUI) session**: macOS grants Bluetooth only through a TCC
prompt, and a LaunchDaemon (no GUI session) can't be granted it.

**One-time setup** (as the build user, no sudo):

```sh
pi/hitl/phone/impossible/install.sh     # builds the pinned upstream commit, installs both, starts the provider
```

The first start shows **"“ImpossiBLE-Mac” would like to use Bluetooth."** on the Mac's
screen; click **Allow** once (or System Settings → Privacy & Security → Bluetooth). The
provider is signed with the bench's development identity, so the grant survives
rebuilds. After a `darwin-rebuild switch` the launchd agent keeps it running.

**Run it.** The unit is `pin_only` and of type `ios-sim`, so the CI iOS lane (type
`ios-phone`) never lands on it; reserve it by target:

```sh
bazel run //pi/hitl/phone:ios_reservation -- --server http://mac-mini:8087 \
    --phone-target ios-sim --ble-mode real --flash-c6 --journeys smoke,connect
```

or, on the Mac as the build user (before the catalog is live), drive phone_e2e directly
against the build server with the unit's env:

```sh
HITL_PHONE_TARGET=ios-sim HITL_IOS_SIM_UDID=<udid> HITL_IOS_SIM_BLE=impossible \
IOS_BUILD_SERVER=http://127.0.0.1:8099 HITL_WEB_DIST=<web/dist> \
python3 pi/hitl/phone/phone_e2e.py --phone-target ios-sim --journeys smoke,connect \
    --wifi-ssid mac-mini-hitl --wifi-pass "$HITL_WIFI_PASS" --improv-name "<the C6's name>"
```

The lane probe routes away from (or, pinned, fails on) a unit whose bridge is down
(`/tmp/impossible.sock` missing), and `sim-launch` refuses a real-BLE launch without the
shim or the socket, so a missing bridge fails at once instead of as a BLE scan timeout.
Limits from upstream: the central role only (all the app needs), and one simulated app
at a time per provider.

## BOM (MVP stations)

**Android station** — an **Apple-silicon Mac mini** (emulator via Hypervisor.framework) OR a
**Linux box with `/dev/kvm`** (≥16 GB RAM). Note: since the emulator runs on Apple silicon, the
Mac mini below can host **both** the Android and iOS lanes — one machine covers both stations.
| Item | Notes |
|---|---|
| Apple-silicon Mac mini **or** a Linux box (x86-64, or aarch64 with a pinned CI emulator) with a hypervisor (`/dev/kvm`) | runs the emulator + this station |
| Android SDK + emulator + system image + `adb` | **provided via Nix** — no ad-hoc install (below) |
| USB Bluetooth dongle (e.g. RTL8761/CSR 4.0+) | for the real-BLE tier (Netsim/Bumble ↔ host BlueZ) |
| 1× ESP32-C6 dev board (optional) | real device over RF; or use the shared rig |

**iOS station:**
| Item | Notes |
|---|---|
| Apple-silicon Mac mini | the only host that runs the iOS Simulator + `tools/ios_build_server.py` |
| (none) | the ImpossiBLE bridge uses the Mac's built-in Bluetooth (no dongle) |
| 1× iPhone (cheapest supported) + USB-C cable | real-device BLE (the Simulator has none) |

**Shared:** access to the HITL rig (`$HITL_SERVER`) + ≥1 reservable ESP32-C6 for the
`--reservation` lane; the synthetic fixture is in-repo (`testdata/synthetic_y_junction.binpb`).

**Future — gantry / ambient-light rig (not MVP):** a motorized gantry or small arm to
swing a real phone around a physical known-map fixture (a rigid LED strip whose geometry
matches a `.binpb`), plus DMX/PWM-controllable light panels to sweep ambient level — to
close the sim-to-real gap (bloom, rolling shutter, sensor noise, ambient contrast) the
synthetic source can't, enabling the exposure/blob-tuner hill-climb. Design, hardware
list and metrics: [MOVING_CAMERA_RIG.md](MOVING_CAMERA_RIG.md) (#448).

## Status

Verified end to end (in-container): smoke + connect + config + mapping + **mapping_capture** +
**mapping_solve** over the app-driver, against the mock (and connect/config/mapping against a
real rig C6). `mapping_capture` drives the real capture screen + synthetic camera through the
real detector + decoder (all LED ids recovered); `mapping_solve` adds the synthetic IMU and
runs the real on-device VIO solve to a solved map (sub-pixel reprojection, full fixture
recovered). The Android SDK/adb/emulator are wired into the build via Nix
(adb builds + runs on aarch64 here; the emulator builds on macOS/linux-x86_64 from upstream).
The custom linux-aarch64 emulator derivation is complete and its download endpoint is verified
reachable, but the arm64-**Linux** emulator is **discontinued upstream** (the CI branch froze in
2025-03 and its artifacts are GC'd — nothing live to pin), so use a **macOS or linux-x86_64
station**, where the emulator comes from nixpkgs with no pin. The **real-BLE** peripheral
(Bumble Improv GATT) +
its real-GATT test are done and CI-tested in-container, and the app has the `?ble=real` toggle;
what's left there is the station-only spike (emulator boot + Netsim + the Web Bluetooth chooser
under automation). Remaining: on a **macOS or linux-x86_64 + KVM** station (arm64-Linux
emulator is discontinued upstream — no pin possible), boot the emulator + run the journeys,
then the emulator real-BLE spike over Netsim. The iOS station is live: real iPhones
(`ios-phone`, `ios-phone-2`) and the Simulator with real BLE over ImpossiBLE (`ios-sim`).
