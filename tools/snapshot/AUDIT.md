# Splanc screen audit

Snapshot is a local reference for reviewing Splanc’s UI. [Open Snapshot](http://127.0.0.1:4174/)
to start on First run. The sidebar lists ten flows and their subflow jump links. First run’s
links skip directly to each setup state group. Individual screenshot cards also have linkable
IDs. Open a screenshot to inspect the full image.

The inventory follows the app’s router, tab bar, global menu, drawers, sheets and full-screen modes.
A route in this document starts after the app’s `#`. Device and network behavior is simulated where
possible, using Splanc’s demo hooks and the existing layout scenarios. The **Review states** column
identifies meaningful UI differences to review, including cases that need more simulation or device
time. The gallery is the record of screenshots available to inspect today.

## First run

The setup journey has three entry points. A fresh install can connect to an existing fixture, pair a
bridge or flash a board. A fixture that connects without a stored map can then open the new-fixture
wizard. The booklet QR opens a separate kit-specific sequence.

| Snapshot subflow and screen group      | App entry                        | Review states                                                                                                                                                                                                              |
| -------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Getting started · Welcome              | `/onboard` or empty app launch   | Fresh install, connection methods, flash path, skip to Effects, existing fixture connected, choose first effect, tutorial entry.                                                                                           |
| Connect a fixture · Connection methods | Welcome or Device drawer         | Connect picker, already-saved network, nearby fixture, browser or platform Bluetooth unavailable, no discovery yet, alternative methods.                                                                                   |
| Connect a fixture · Wi-Fi              | Bluetooth → set up via Wi-Fi     | Scan and choose fixture, pick saved network or enter credentials, rejected password, retry, join in progress, direct versus LAN reappearance, network timeout and success.                                                 |
| Connect a fixture · Direct             | Bluetooth → direct               | Scan, select, link and success, busy fixture, cancellation, no result or device disappears.                                                                                                                                |
| Connect a fixture · Address            | Manual address                   | Address entry and validation, TLS trust instructions, accepted or declined trust, unreachable server, retry, reconnect after trust.                                                                                        |
| Bridge setup · Pairing                 | `/bridge/setup`                  | Introduction, discover, Wi-Fi credentials, staged wait for online, stage-specific failure and retry, paired, bridge already known, setup unavailable.                                                                      |
| Flash & configure · USB                | Welcome or Device drawer → Flash | Board and image choice, missing browser support, USB permissions and cancellation, no board, connection, install progress, package or device mismatch, flash failure and retry, verify and finish, next connection method. |
| Flash & configure · New fixture        | `/new-fixture`                   | Name, LED count and validation, color order, confirmation, saving, done, failure and recovery, automatic opening after a no-map fixture connects.                                                                          |
| Kit setup · QR & connection            | `/kit/:id`                       | Coil booklet welcome, unknown kit, offline, connecting, connected, firmware too old, Bluetooth or address fallback.                                                                                                        |
| Kit setup · Lid, fades & test          | `/kit/coil` after connection     | Factory pad and DIY wiring instructions, lid setup running/error, default fades/saving/error, waiting for touch, touch accepted, skip and finish.                                                                          |

## Effects and editor

The Effects tab owns browsing and playing. The editor has a separate viewport and navigation for
editing the source and inspecting outputs.

| Snapshot subflow and screen group     | App entry                                 | Review states                                                                                                                                                                                                                   |
| ------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Effects library · Browse              | `/effects` or launch with a known fixture | Offline, connected, reconnect, active/playing effect, favorites and folders, search and no matches, tags, sort and layout, new/import/AI entry.                                                                                 |
| Effects library · Manage              | Effect row action menu                    | Rename, tags, folder move/create, duplicate, export, delete confirmation, effect already on fixture, import collisions and errors.                                                                                              |
| Play & tune · Tune                    | Tap an effect or its adjust control       | Local preview, playing, tuning with a fixture or offline, loading and retry, typed uniform values, brightness, reset and saved looks/keypoints.                                                                                 |
| Editor workspace · Code               | `/effects/edit/:id`                       | New, existing, missing and built-in read-only effect, rename/duplicate, code with caret, output busy/compiled, diagnostic warning or error, inline location and tooltip, format, dock/tab management and phone/desktop layouts. |
| Editor workspace · Uniforms & preview | Editor dock                               | No compiled values, scalar/enum/bool/vector/color/matrix, reset, local map selection, sample/fixture preview, play and animation, video source available/unavailable.                                                           |
| Device & tools · Device & disassembly | Editor dock                               | Disconnected, device info, send/upload and apply error, hardware/format compatibility caveat, raw diagnostics, disassembly and compiler output, no artifact and downloaded output.                                              |
| Device & tools · Chat, MIDI & video   | Editor dock or workspace menu             | Chat without provider, provider ready, running, tool trace, proposed code and apply/undo, canceled/error, credit exhaustion, MIDI mapping and inactive input, camera/video no source, permission, preview and controls.         |

## Maps & capture

There are three distinct map surfaces. Maps is the phone’s library, Device map is a read-only view
of the active fixture’s map, and the workspace owns editing. Camera capture and calibration share an
overlay shell.

| Snapshot subflow and screen group     | App entry                       | Review states                                                                                                                                                                                         |
| ------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Maps library · Library                | `/maps`                         | Samples, saved maps, no results, search and tags, folders and sorting, import/export, import conflict and actions, add-map sheet and entry to room localization.                                      |
| Maps library · On the fixture         | Maps device card, `/device-map` | No active device or feature, reading, nothing stored, already in library, unsaved, missing points, read failure/retry, device map preview and save-to-phone.                                          |
| 3D map workspace · Geometry & actions | `/map/:id`, `/map/:id/topology` | Preview/orbit, layers, axes and selection, missing map, topology table and order, transform and staging, cleanup, export formats, write to fixture, attach to mesh and update/save errors.            |
| Camera capture · Camera & start       | New map → `/capture`            | Name and target, permission prompt outside Splanc, no camera/denied, opening camera, no fixture, ready, shooting and channel progress, advanced LED/exposure/diffuse settings, early stop, reconnect. |
| Camera capture · Solve & review       | `/capture` with observations    | Solve progress, insufficient detections, retry/discard and save, additive scan, registered/unregistered, joint solve, accept or reject merge and writeback failure.                                   |
| Camera capture · IMU calibration      | `/capture?calibrate=…`          | Aim at fixture, staged views, weak sample/re-take, verified solve, feature unavailable, writeback success or phone-local deferred retry.                                                              |

## Fixtures

Management starts in the Device drawer. Configuration pages are feature-gated by the active
fixture’s firmware.

| Snapshot subflow and screen group     | App entry                                   | Review states                                                                                                                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Device drawer · Discovery             | Device tab or status pill                   | Empty, connected, in progress, nearby and known, stale or address changed, TLS trust/retrust, reconnect progress, disconnect, switch, direct Bluetooth and bridge entries.                                                                                     |
| Device drawer · Fixture details       | Tap a row or menu                           | Name and edit, address, version, connection/RTT and network policy, connect/disconnect, rename, forget confirmation, move to folder, OTA, share and capability-gated actions.                                                                                  |
| Hardware & updates · Hardware Setup   | `/settings/hardware`                        | Disconnected, reading, unsupported firmware, pin layout and conflicts, output LED count/order, strip layout, test color/brightness, apply/reboot, error and recovery.                                                                                          |
| Hardware & updates · Firmware         | Device detail → Update or Flash & configure | Version check/available, staged update, transfer error, reboot and reconnect, unavailable upgrade, recovery flash. USB install is under First run.                                                                                                             |
| Power & schedules · Power transitions | Device drawer, `/device/transitions`        | Power on/off and mid-transition, disconnected/unsupported, per-direction summary, fade/cut/effect, effect and saved look, duration, try, boot behavior, write and retry.                                                                                       |
| Power & schedules · Schedule          | `/device/schedule`; device clock section    | Empty/populated/full, unsynchronized clock and location status, rule toggle, time/sunrise/sunset and offsets, day presets/custom, power/brightness/effect/trigger and detail, explicit location permission or map choice, review/edit/delete and save failure. |
| Sensors & color · Touch               | `/sensors`                                  | Unsupported, assistant setup and manual TTP223 wiring, driver build/install, debounce/guard, power trigger, live count/test, failure and recovery. The kit-specific version lives under First run.                                                             |
| Sensors & color · Color correction    | `/settings/color-correction`                | Offline versus fixture output, channel calibration, correction enable, test white and RGB, device/phone persistence and reset.                                                                                                                                 |

## Mesh & bridge

Pairing is part of First run. Routine mesh management and bridge sessions have their own pages.

| Snapshot subflow and screen group       | App entry                             | Review states                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create & manage a mesh · Create         | `/mesh/new`, `/mesh/add/:id`          | Intro, no available fixtures, selection, name, channel or pairing progress, success/partial failure, stale or unreachable fixture, add to existing mesh.                                       |
| Create & manage a mesh · Members        | Device drawer → Mesh                  | Gateway, individuals and all-fixture group, member health, partition/disconnected, choose target, manage/rename, add/remove/leave and firmware caveats.                                        |
| Mesh map & localization · Mesh map      | `/mesh/topology`                      | Placed and unplaced fixtures, link/hop/health views, selected node detail, bridge node, old member firmware, no map or no leader.                                                              |
| Mesh map & localization · Localize room | `/room`                               | Room and reference choice, camera availability, observe fixtures, confidence, placement or retry, save or cancel.                                                                              |
| Sharing & access · Share links          | Fixture or Mesh share sheet, `/share` | Invitation details, create/copy/share, scope and expiration, invalid, expired, already applied, accept, saved and recoverable transfer failure. QR and native share sheets are platform-owned. |
| Live via bridge · Bridge session        | `/bridge`                             | No paired bridge, discover/select, connecting, connected fixture picker, per-fixture/all targets, rendering, retry, disconnected and stopped.                                                  |

## Live & guest modes

| Snapshot subflow and screen group     | App entry                               | Review states                                                                                                                                                                    |
| ------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Show mode · Decks & crossfade         | `/show`                                 | Offline, effect selection, cue both decks, RGB or alternative crossfade, keypoints/looks and action state, effect upload errors, MIDI mapping, learn/rebind/unbind.              |
| MIDI controllers · Connection & learn | `/settings/midi`                        | Unsupported or denied Web MIDI, enabled with no controller, connected, incoming message, name a control, semantic binding and meters, clear, Twister download/setup/confirm.     |
| Play, kiosk & Acid · Guest Play       | `/play`; device detail → kiosk settings | Owner enable/disable and attract effect, guest connection pending/unavailable, active preset and sliders, countdown, automatic return to attract, no preview map, exit.          |
| Play, kiosk & Acid · Acid Mode        | `/acid`, `/acid?play=1`                 | Owner/guest chrome, suggestion and input, microphone permission, listening/transcription, work in progress, result, missing provider, busy/try again, credit limit and fallback. |

## Settings

| Snapshot subflow and screen group         | App entry           | Review states                                                                                                                                    |
| ----------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Appearance & behavior · Appearance        | `/settings`         | Theme/system/light/dark, accent, UI scale, LED preview styling, accessibility and reset.                                                         |
| Appearance & behavior · Behavior & camera | Settings → Behavior | Rear/front camera behavior, resolution/exposure/detection, capture and device preferences, tutorial launch/reset, grouped storage/debug actions. |
| Appearance & behavior · Backup            | Behavior → backup   | Backup/export, file import, merge/overwrite choice, success/import error, empty data.                                                            |
| Saved Wi-Fi · Networks                    | `/settings/wifi`    | Empty, add, validation, populated list, default, edit/rejected password, delete and return to provisioning.                                      |

## AI & credits

These scenarios use the existing mocked accounts and checkout responses. Stripe, StoreKit and
sign-in provider dialogs are owned by those platforms.

| Snapshot subflow and screen group                  | App entry                                                                              | Review states                                                                                                                                                                                   |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Models & account · Model setup                     | `/settings/ai`, editor, AI entry points                                                | Provider list and model setup, no provider/key, Splanc credits, OpenRouter free flow, API key/endpoint, configured and invalid settings.                                                        |
| Models & account · Account status                  | Settings → AI                                                                          | No account, credit balance and statement, low/anonymous, signed-out restoration, native account.                                                                                                |
| Buy credits on the web · Start & secure            | `/credits`                                                                             | Intro, anonymous without recovery, email entry/code/incorrect or in use, provider sign-in, feature unavailable.                                                                                 |
| Buy credits on the web · Pack & checkout return    | `/credits`, `/credits/return`                                                          | Packs, handoff, successful, pending, canceled, payment-check error and retry.                                                                                                                   |
| Buy credits on iOS · Consent & packs               | Native `/credits`                                                                      | Age consent/default/chosen, native catalog, returning buyer, older build without StoreKit.                                                                                                      |
| Buy credits on iOS · Purchase outcomes             | Native `/credits`                                                                      | In progress, credited, Ask to Buy, paid but not yet credited, cancellation and store error.                                                                                                     |
| Restore & manage access · Email recovery & removal | `/credits/restore`, `/credits/email`, `/credits/removeEmail`, `/credits/delete`        | Recover by email and code, success, remove recovery email, delete confirmation, bad or stale code.                                                                                              |
| Restore & manage access · Apple & Google           | `/credits/signin`, `/credits/signout`, `/credits/unlinkApple`, `/credits/unlinkGoogle` | Protect new account, linked-to-another conflict, existing account restored or missing, link success, manage a linked or unlinked account, sign out, unlink final method, delete linked account. |

## Help & diagnostics

| Snapshot subflow and screen group                  | App entry                                 | Review states                                                                                                                                     |
| -------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tutorial, about & docs · Tutorial                  | Help prompt, Settings → Behavior, or menu | Offer/dismiss, setup-aware steps, skip and restart, screen-specific pointers, completion.                                                         |
| Tutorial, about & docs · About & docs              | `/about`, `/about?tab=docs`               | Build and links, docs index and article, dependencies/license, What’s new open/dismiss, feedback.                                                 |
| Performance & calibration · Performance            | `/perf`                                   | No device, active effect/VM or measured source, graphs and zero samples, fps targets, model budget.                                               |
| Performance & calibration · Calibration & profiles | `/perf/calibrate`, `/perf/profiles`       | Setup, device needed, stages/progress, result and saved profile, failure/cancel, empty and populated profiles, import/export.                     |
| Diagnostics & support · Debug connection           | Settings → Behavior, capture outcomes     | Logs and debug toggle, local server connect, attempt/connected and bounded actionable failures, capture-bundle queue/export/clear, error reports. |

## Review scope and evidence

- Captures use a 390 × 844 browser viewport at 2×. Tall previews open to the full image. The gallery
  layout works independently of the app’s UI theme.
- Existing layout scenarios cover first run, bridge, device drawer, new fixture, mesh and credits.
  Additional scenarios drive the app through Playwright using its demo hooks or explicit fixture
  replies.
- OS and browser prompts, native launcher/PWA installation, physical USB behavior, Bluetooth scan
  radios, LAN discovery, actual light output, real checkout and Apple/Google provider screens
  require a real environment. The gallery can show the Splanc screens before and after those
  interactions.
- Compiler and driver builds, capture solves and supplemental scans, firmware install and OTA, and
  multi-device recovery can exercise real backend behavior. A simulated status or fixture response
  is evidence for the associated UI only.
- To add or reproduce a capture, see the [Snapshot README](README.md). The catalog defines the path,
  actions and expected visible element for each captured state.
