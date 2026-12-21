# iPhone UI automation on the Mac benches

Real iPhones show system UI that no app API can answer, for example the
permission prompts (Bluetooth, Local Network, notifications) and the Settings
screens (Wi-Fi). `ios_ui.py` drives that UI through XCUITest, so agents and the
iOS journeys can clear it without anyone touching the phone.

## How it works

- **Runner.** Appium's open-source WebDriverAgent (WDA), pinned to `v16.15.3` with
  its sha256 in `ios_ui.py`. It is built once per bench, signed with the bench's
  development team (`HITL_SIGN_*` / `HITL_ASC_*`, bundle id `dev.splanc.wda.runner`),
  and registered for each phone it serves. It runs on the phone under
  `xcodebuild test-without-building` and serves HTTP on port 8100.
- **Transport.** The Mac reaches WDA at the phone's CoreDevice tunnel address
  (`devicectl device info details`, `tunnelIPAddress`). This needs USB (or
  CoreDevice Wi-Fi pairing), not the phone's own Wi-Fi, so it still works when the
  phone is on the wrong network.
- **Who runs what.** Only the build user (Xcode plus the signing keychain) can build
  and start the runner. The launchd `ios-build-server` does this with its
  `ui-runner` and `ui-runner-stop` tasks. A reservation session (the `hitl` user)
  asks for a runner over loopback and gets back its URL. Everything else is plain
  HTTP and Python stdlib.

## Use it

From the container, reserve the unit, then run commands on its phone:

```sh
bazel run //pi/hitl/phone:ios_ui_remote -- --server http://mac-mini:8087 --unit ios-phone-2 \
    -c "screenshot -o phone.png" -c "alerts-clear" -c "wifi-status"
```

Commands (`ios_ui.py --help`):

| command                                         | what it does                                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `screenshot -o F`                               | PNG of the screen                                                                         |
| `tree [-o F] [--format description\|json\|xml]` | the accessibility tree                                                                    |
| `tap --label L [--contains]` / `tap --xy X,Y`   | tap an element or a point                                                                 |
| `alert [--press B]`                             | show the current alert and its buttons, or press one                                      |
| `alerts-clear`                                  | answer every pending alert using the allowlist; unknown alerts fail                       |
| `launch B` / `terminate B` / `home`             | app lifecycle                                                                             |
| `wifi-status` / `wifi-join --ssid S`            | read or join Wi-Fi in Settings (the PSK comes from `HITL_WIFI_PASS` and is never printed) |
| `wifi-join --ssid S --private-address-off`      | join, then turn the network's Private Wi-Fi Address off (best effort)                     |
| `wifi-forget --ssid S`                          | forget a saved network (Settings > Wi-Fi > (i) > Forget This Network)                     |
| `watch --seconds N`                             | run the allowlist watcher                                                                 |
| `runner-build` / `runner-start` / `runner-stop` | runner management (build user only)                                                       |

## The bench network: joined only while a test holds the phone

A Mac bench's host AP admits only a few stations (hitl-rig-mac-2: 5, a firmware
limit), so an iPhone that stays on it between tests takes a slot a reserved C6 needs.
So the phone holds the bench network only during a test:

- `ios_reservation` runs `wifi-join --private-address-off` right after it reserves the
  phone, for the session's `HITL_WIFI_SSID`. With the private address off, the phone
  joins with its real MAC, so the AP sees one stable station per phone.
- `Reservation.release()` runs `wifi-forget` for any unit with an iPhone
  (`HITL_IOS_UDID`) and a network (`HITL_WIFI_SSID`); see
  `pi/hitl/harness/ios_wifi_release.py`. It is best effort and time-bounded (runner
  wait 90 s, whole step 180 s), and never changes the verdict. Opt out with
  `HITL_IOS_WIFI_FORGET=0`.

Both need the phone's UI automation (the one-time step below). Without it the join
and the forget log why and leave the phone's network as it is.

## The allowlist watcher in the iOS journeys

While `ios_journeys` / `ios_reservation` run, `IosDeviceTarget` starts an
`AlertWatcher` before it installs and launches the app, and stops it when the app
quits. The watcher:

- answers **only** the prompts in `ios_ui.ALERT_RULES`. These are `dev.splanc.app`'s
  own prompts: Local Network, Bluetooth, notifications, camera, microphone, motion,
  speech and location. Each rule matches the alert title for that app by name, and
  lists the buttons to press in order of preference;
- logs every alert it sees and what it did (`[ui-watch] ... -> pressed 'Allow'`),
  then prints a summary at the end, so a permission regression shows up in the log;
- leaves any other alert alone, saves a screenshot of it (fetched back to the
  container), and fails the run.

The bench's `ios-build-server` must be new enough to have the `ui-runner` task. An
older one answers `unknown task`, and the watcher then says to update its checkout
and restart it (launchd `org.nixos.ios-build-server`).

`HITL_IOS_UI_WATCH=auto` (the default) runs the watcher when the bench can start a
runner, and logs a warning when it can't. `require` fails the run instead, and
`off` turns the watcher off. Switch the default to `require` once every iOS bench
has done the one-time step below.

## One-time owner steps

### Needed now (about 30 s per phone)

- **Enable UI Automation** on each iPhone: Settings > Developer > Enable UI
  Automation, then enter the passcode or use Touch ID. Until this is done, iOS
  shows "Enter iPhone Passcode for XCTest" (or "Touch ID for XCTest") when the
  runner starts, and the runner times out. No tool can answer that prompt: it is
  the gate that keeps UI automation out until someone authorises it.
- **Passcodes (checked 2026-12-16).** Both mac-mini phones (iPhone SE and iPhone 13)
  have a passcode. Both were unlocked when checked: devicectl reported
  `passcodeRequired: false` and `unlockedSinceBoot: true`, and the XCTest
  passcode / Touch ID prompts confirm a passcode is set. After a reboot, a phone
  with a passcode stays locked until someone unlocks it by hand, and while it is
  locked UI automation cannot run. To avoid that, turn the passcode off: Settings >
  Face ID/Touch ID & Passcode > Turn Passcode Off.

Once UI automation runs, the layer can change everything else itself:
Auto-Lock to Never (Settings > Display & Brightness), automatic iOS updates off
(Settings > General > Software Update), and the Wi-Fi network.

### Optional: supervision (scoped only, not done)

Supervising a phone with Apple Configurator (or its `cfgutil` CLI) on the Mac
would remove the rest of the manual touch-points:

- **What it costs.** Supervision is applied by Apple Configurator's "Prepare", which
  **erases the phone** (restore plus setup). All apps, pairing, Wi-Fi and the
  Developer Mode setting have to be redone afterwards. Developer Mode needs one
  tap on the phone after the restart.
- **Steps (per phone).**
  1. Install Apple Configurator from the Mac App Store, then Automation Tools for
     `cfgutil`.
  2. Create a supervision identity (Configurator > Settings > Organizations) and
     keep its certificate and key on the Mac.
  3. Prepare > Manual > Supervise, and skip every Setup Assistant pane.
  4. Re-enable Developer Mode, re-pair with Xcode, and re-register the phone. The
     bench's build does this headlessly with `-allowProvisioningDeviceRegistration`.
- **What it enables.**
  - Silent profile installs: `cfgutil install-profile` with the supervision
    identity. A Wi-Fi payload (`com.apple.wifi.managed`) then joins the bench Wi-Fi
    with no taps.
  - Restrictions: defer iOS updates up to 90 days (`enforcedSoftwareUpdateDelay`)
    and block other hosts (`allowHostPairing=false`).
  - No "Trust This Computer" prompt for the supervising Mac.
- **What it does not do.** iOS has **no MDM or profile payload that pre-grants an
  app's Bluetooth or Local Network permission.** Privacy-preferences control
  payloads are macOS-only. So the UI layer is needed even on supervised phones.
  Supervision also cannot remove an existing passcode, and cannot enable UI
  Automation.

No phone will be erased or supervised without a separate go-ahead.
