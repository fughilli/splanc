# Kiosk mode

A public, locked-down mode for unattended installs (first use: the Halloween 2026
stoop installs, SpookySplanc1/2). Visitors connect, mostly over BLE, and play with
the effects. They cannot reconfigure the fixture, and nothing they do survives a
reboot or an idle timeout.

Firmware: `firmware/player_app/kiosk_ffi.rs` (state, gate, protocol) and
`main.cpp` (persistence, revert, pushes, console). Protocol:
`shared/protocol/proto/ledmapper.proto` ("Kiosk mode"). HITL gates:
`//pi/hitl/harness:kiosk_netstack` (the lock, persistence, owner) and
`//pi/hitl/harness:kiosk_visitor_netstack` (kiosk v2 visitors, below).

## Protocol

| Arm | Number | Reply |
| --- | --- | --- |
| `get_kiosk_status` | ClientMessage 92 | `kiosk_status` |
| `set_kiosk_config{enabled?, idle_timeout_s?, capture_attract_from_current, owner_secret?}` | ClientMessage 93 | `kiosk_status` or `error` |
| `kiosk_unlock{secret}` | ClientMessage 94 | `kiosk_status` or `error kiosk_bad_secret` |
| `kiosk_visitor_hello{pass, gen}` | ClientMessage 154 | `kiosk_status{visitor_ok}` or `error kiosk_bad_pass` / `kiosk_pass_expired` |
| `kiosk_status` | ServerMessage 52 | reply, and pushed unsolicited (`event`) |

- **Capability:** `welcome.features` contains `"kiosk"`. The app sends `get_kiosk_status` after hello.
  `"kiosk_pass"` adds everything under "Visitors" below.
- **Refusals:** `Error{code: "kiosk_locked"}`.
- **Errors from `set_kiosk_config`:**
  - `kiosk_secret_required`: enabling with no secret stored or given.
  - `kiosk_no_effect`: capturing with no deck-A effect loaded.
  - `kiosk_bad_config`: a secret that is empty or longer than 32 bytes.

## The gate

`lm_kiosk_gate(src, frame)` runs in `main.cpp` ahead of every handler:

- `lm_ws_dispatch`, which serves wss and the BLE player transport, before the live
  mailbox;
- `ws_compute_reply`;
- the old vendor wss handler.

So it also covers OTA and sharded uploads. The source (`SRC_WSS` / `SRC_BLE`)
selects the unlock that applies.

While the kiosk is **enabled** and the source is not owner-unlocked, each
ClientMessage arm is classified (`kiosk_ffi::classify`):

- **Play** (allowed; counts as activity): `set_playback`, `submit_effect` (either
  deck), `set_effect`, `set_uniforms` (the live channel too), `set_texture`,
  `set_brightness` (no cap), `set_crossfade`, `blend_keypoints`, an
  `upload_chunk` of kind EFFECT, `load_stored_effect` (a kiosk effect),
  `loop_control{resume}`, and (D-720) a `mesh_send` whose inner is in the visitor scope.
  With a guest pass, each needs the connection's `kiosk_visitor_hello` first.
- **Read** (allowed; not activity): `hello`, `time_sync_ping`, the get/list
  queries (including `get_stored_map`, the map download), `set_perf` /
  `get_perf_report`, `set_time_base`, `get_ota_status`, `get_kiosk_status`,
  `kiosk_unlock`.
- **Refuse:** everything else:
  - mapping, map/topology/pose uploads, LED count;
  - rename, hardware/colour config, `set_jit`, `set_fps`;
  - keypoint save/delete, sensors/drivers;
  - OTA writes, the FX debugger, Wi-Fi policy;
  - `set_kiosk_config`;
  - any arm not yet classified. A new arm is refused until it is classified.

**Improv Wi-Fi provisioning** is refused while the kiosk is enabled:
`improv_ble_take_credentials` drops the credentials and fails the RPC. Owner
unlock does not re-enable it; disable the kiosk first.

## Persistence

- Nothing a locked message does is persisted. `persist_if_upload` checks
  `lm_kiosk_msg_locked()`, so there are no `/lfs/fx.pb` / `fx_sel.pb` / pose writes.
- An owner-unlocked connection behaves normally and persists.
- **Files.** All are written with the atomic `fs_write_file` (tmp → fsync → rename).
  The snapshot frames are written before the record, so a power cut never leaves a
  record pointing at a torn snapshot.
  - `/lfs/kiosk.cfg`: the 172-byte record (version 2). It holds enabled, has_attract,
    the timeout, the attract brightness, the secret and the attract effect id; then the
    guest pass and its generation and expiry, the pass-required / loop-on-idle /
    visitor-mesh / visitor-AI switches, the visitor group, and up to 8 kiosk effects
    (FNV-1a hashes of their ids). A version-1 record (112 bytes, kiosk v1 firmware) still
    reads: the new fields take their defaults (all switches on, no pass yet).
  - `/lfs/kiosk_fx.pb`: the attract effect, as a `submit_effect` frame re-encoded
    from deck A, with JIT patches undone.
  - `/lfs/kiosk_un.pb`: its live uniforms, as a `set_uniforms` frame.
- **Boot.** With the kiosk enabled and a snapshot stored, the device replays the two
  snapshot frames instead of `fx.pb` / `fx_sel.pb`. It then parks deck B, sets the
  crossfade to deck A and restores the attract brightness.

## Back to the show

- Every Play op restarts the idle timer. An owner-unlocked connection's Play ops
  count too: what shows is no longer the captured snapshot, so it returns after the
  owner leaves unless they re-capture.
- After `idle_timeout_s` (default 120, range 10..86400) with no visitor activity,
  `lm_kiosk_tick` asks for the return, only if a visitor changed something since the
  last one. **A visitor still connected holds it** (they are playing, or reading the
  screen): up to 10 timeouts, a backstop for a phone that never drops. D-719's takeover
  bounds the BLE case (below).
- **Where it goes:** to the running loop's current entry when `loop_on_idle` and a loop
  runs (`lm_loop_kiosk_revert` semantics: the loop resumes), else to the attract
  snapshot.
- **How:** a crossfade, never a cut. The snapshot's two frames are read outside the
  player mutex, loaded onto the deck that is NOT showing, and `start_xf_ramp` glides
  there over 2 s; the brightness the show had before the visitor glides back with it.
  The show may therefore end up on deck B: a re-capture (`capture_attract_from_current`)
  takes the showing deck. Only when the fade is impossible (a power transition holds
  deck B, no heap) does it fall back to the old cut (replay onto deck A, park deck B).
- **A visitor's "Back to the show":** `loop_control{action: RESUME}` is a Play op for a
  visitor (the other loop actions stay the owner's): the return starts at once (on its
  `apply_at_ms` frame if it carries one).
- **The scratch wipe (D-717):** a visitor's own effect (a `submit_effect` without
  `store` from a locked connection, loaded now, held or staged) is marked scratch on its
  deck. Once the return's fade is over, every scratch deck that no longer shows is
  deactivated and cleared (its bytecode freed); `kiosk_status.scratch_active` reports
  it. A visitor's effect is never written to flash or the effect store; the app may keep
  a copy on the phone.
- The device pushes `kiosk_status{event: REVERTED}` when the return starts.
- While any connection is owner-unlocked, the timer is held.
- **Pushes**, to every open connection, wss and the BLE central, each with its own
  `owner_unlocked`:
  - `REVERTED`;
  - `ACTIVITY`: the first visitor activity after the attract show;
  - `CONFIG`: owner config, or the console `kiosk off`.
- The app counts down locally from `idle_remaining_s` and resets to
  `idle_timeout_s` whenever it sends a Play op.

## Visitors (kiosk v2, `"kiosk_pass"`)

- **The guest pass (D-715).** `set_kiosk_config{rotate_guest_pass}` makes 16 random
  bytes on the device (`esp_fill_random`) and bumps `guest_pass_gen`;
  `guest_pass{bytes}` sets one (the same pass on every lamp of a mesh kiosk, one QR).
  The pass is returned only in the reply to an owner (unlocked, or the
  `set_kiosk_config` that turned the kiosk on); never in a push, never to a visitor.
  The app puts it in the QR's URL fragment (`#/kiosk?...&p=...`): a scoped token,
  revocable by rotation, never an owner key.
- **Play needs the pass** while `guest_pass_required` (default on) and a pass exists:
  a locked connection's Play op without a good `kiosk_visitor_hello` on that connection
  is refused `kiosk_pass_required` (reads stay open, so the app can say "scan the QR").
  A wrong pass or generation gets `kiosk_bad_pass` and the 2 s lockout; a pass past
  `guest_pass_not_after_s` gets `kiosk_pass_expired` (only once the clock is set:
  without a clock the pass stands, rotation is the real revocation). A rotation ends
  every visitor's pass at once.
- **Kiosk effects.** `kiosk_effects{effect_ids}` (at most 8; empty = every stored
  effect) are the stored effects a visitor may `load_stored_effect`; others are refused
  `kiosk_not_allowed`. `kiosk_status.kiosk_effect_mask` bit i says the i-th entry of
  `list_stored_effects` (in the reply's own order) is one.
- **One visitor at a time (D-719).** A BLE central that is not owner-unlocked and has
  not played for 60 s (or never played, 60 s after connecting) is disconnected
  gracefully (`improv_ble_request_disconnect`), once per connection, so the next phone
  can connect.
- **The advertisement.** The BLE scan response carries a kiosk marker before the name
  (shortened to fit): Manufacturer Specific Data `05 FF FF FF 'K' flags` (company id
  0xFFFF, the reserved test id), flags bit0 kiosk on, bit1 the QR's pass is required,
  bit2 a visitor is connected, bit3 visitors control the mesh group (set only while the
  fixture is in a mesh). The primary
  advertisement (the Improv service UUID phones filter on) is unchanged. Advertising
  stops while a central is connected, so "busy" is seen only by a scanner that caught
  the last advertisement. Since the mesh presence beacon (firmware-v1.19.4,
  mesh-discovery-invite.md §5.1) the primary advertisement also carries company id
  0xFFFF ('P'). A scanner that keeps one manufacturer entry per company id (BlueZ, so
  bleak and Chrome on Linux) holds whichever of the two arrived last, so a scanner
  must look at every report in its window, not a snapshot at the end. The apps do:
  the native scan keeps a fixture's marker once any report showed it
  (`nativeBlePlayer.ts`), and Chrome's chooser lists a device once any report matched
  the 'K' filter. Android merges the advertisement and its scan response into one
  record, in which the scan response's 'K' comes last and wins.
- **The mesh group (D-720).** With `visitor_mesh` (default on), a visitor's `mesh_send`
  plays the whole group (`visitor_mesh_group`, 0 = every member):
  - the gateway lamp (the one the phone is connected to) needs no gateway session: its
    kiosk checked the pass. It relays only the visitor scope
    (`splanc_mesh::gateway::visitor_arm`: `set_effect`, `set_uniforms`,
    `set_brightness`, `set_crossfade`, `blend_keypoints`, `load_stored_effect`, a
    `submit_effect` without `store`, `loop_control{resume}`), to the kiosk's group
    whatever the app asked, on the non-admin mesh port `VISITOR` (26). No schedule,
    settings or firmware rights. A visitor's own effect goes as one visitor scene
    (each member fetches the blob and loads it at once, never staged or stored).
  - each member checks the visitor scope again and its own kiosk (`visitor_mesh` on),
    then dispatches the frame through its kiosk gate as `SRC_MESH_VISITOR`: never
    persisted, a scratch effect, and the member waits for the gateway's return (30 s
    grace past its own timeout, then it returns alone).
  - the gateway's own return (its idle timeout) is relayed to the group as
    `loop_control{resume}` 300 ms ahead on the show clock, so every lamp fades back on
    one frame.
- **AI authoring (D-718)** is the app's: `visitor_ai` (default on) is stored and
  reported for it. With it off the lamp also refuses a visitor's OWN effect (D-751):
  a `submit_effect`, a sharded effect upload, or a `mesh_send` of one, direct or relayed
  to a member, answers `kiosk_not_allowed`; the kiosk's list still plays. Owner sessions
  are not affected.

## Owner

- **Unlock:** `kiosk_unlock{secret}` unlocks only the connection that sent it,
  until that connection drops. `lm_kiosk_tick` clears an unlock on any connect or
  disconnect edge of that transport.
- **Wrong secret:** a 2 s lockout on further attempts.
- **The secret** travels in the clear over BLE and is stored in plain text on
  flash. It keeps visitors out; it does not resist an attacker with the board.
- **Recovery:** the USB serial console `kiosk off` disables the kiosk (persisted)
  and drops all unlocks. `kiosk status` (or bare `kiosk`) prints the state.
- **Recovery without a cable** (`power_rhythm_core.h`, #2294): switching the lamp off and
  on in a set rhythm turns kiosk mode off and nothing else (on a lamp in a mesh the same rhythm also
  opens the way out of it, mesh.md "The way out": it works while the kiosk is locked, whatever
  `power_unlock` says, and leaves the lock on). `set_kiosk_config.power_unlock`
  (default on) switches this off; `kiosk_status` always reports it, so a missing field
  means firmware without it. Whoever can reach the switch can do it: that is the point,
  and the reason for the setting.
  1. Six starts in a row that each lasted 1 to 10 s. The sixth opens a window of 2 min: the
     lamp blinks three times and its first light pulses.
  2. Off and on once more, 12 to 120 s into the window: kiosk mode is off, the lamp blinks
     and the event log lists `kiosk_off`. Earlier, it is a seventh start of the rhythm and
     opens the window again; later, it does nothing.
  - Only starts after a loss of power count (power-on, brownout), never a crash, a
    watchdog or a restart by the firmware. 10 s of steady power end the row.
  - The count is one small record in NVS, written once per counted start, 1 s into it
    (the start that completes the rhythm: once more at 12 s), and only while there is a
    lock the rhythm may take off or the lamp is in a mesh. It is removed again after 10 s, without a new record. A store that is full or fails
    neither delays the start nor takes a lock off.
  - Lamps on one switch all do it together. The app's help gives times with room on both
    sides (5 s off, 5 s on, then half a minute), so it works without seeing the light.

### Enabling on a fixture

1. Connect while the kiosk is disabled.
2. Deploy the attract effect on deck A, tune its sliders, and set the brightness.
3. Send `set_kiosk_config{enabled: true, owner_secret, idle_timeout_s: 120}`.
   - With no snapshot stored, enabling captures one.
   - Add `capture_attract_from_current: true` to re-capture.
4. To change it later:
   1. `kiosk_unlock{secret}`;
   2. deploy and tune;
   3. `set_kiosk_config{capture_attract_from_current: true}`.

## Opening the iOS app from the QR

A kiosk QR is `https://splanc.io/app/#/kiosk?v=1&f=…&p=…` (loop/kiosk spec §3.2). Safari
on iOS has no Web Bluetooth, so an iPhone visitor needs the native app, which reaches the
fixture over CoreBluetooth.

- **App installed.** The camera scan is a universal link: iOS opens the app and
  `web/src/net/appLinks.ts` routes it to `#/kiosk?…`. This needs splanc.io's
  `/.well-known/apple-app-site-association` to name the `/kiosk?*` fragment next to
  `/share?*` (the site repo, below). The app opens only these two routes from a link
  (`APP_LINK_ROUTES`).
- **App not installed.** The web page says "Get the Splanc app". iOS passes no link through
  an App Store or TestFlight install, so the visitor scans the QR again after installing,
  or uses the visitor screen's "Find the installation near me" (D-716).
- **Same-domain caveat.** iOS does not open a universal link tapped on a splanc.io page, so
  an "Open in the app" button on `splanc.io/app` can't switch to the app. A camera scan, or
  a link from another app, does.

The site change (the `components` list of the one `details` entry):

```json
{
  "/": "/app/*",
  "#": "/kiosk?*",
  "comment": "Splanc kiosk QR codes (play an installation as a visitor) open the iOS app"
}
```

Merging it deploys the site, so the owner reviews it there. Phones read the file through
Apple's CDN, which caches it, and mostly when the app is installed or updated: check a new
entry with a fresh install a day after the deploy.

## Notes

- **BLE and Wi-Fi.** On the netstack build, a wss client connecting kicks the BLE
  central (`netstack_transport.cpp`: the vestigial post-provision BLE link is
  dropped on the rising edge of a wss session). That doesn't matter at a no-Wi-Fi
  site, but on a bench with Wi-Fi a BLE visitor is disconnected when a wss client
  connects.
- **BLE frame sizes.** BLE frames are capped at 1536 B and replies are serialized.
  `kiosk_status` is under 120 B.
