---
name: splanc
description: Drive Splanc LED players (mapped, 3-D LED fixtures — one or a whole house of them) through the splanc-agent hub — set moods with uniforms, write and deploy FX-engine effects, preview them on the real maps, keep them within each device's frame budget, and treat several fixtures as one room. Use when the user asks to change, create or tune what their Splanc lights are doing.
---

# Driving Splanc players

A Splanc player is an ESP32-C6 (or Pi) running LEDs whose **3-D positions are
known**: a camera mapping pass measured every LED, in meters, and the player stores
that map plus a topology (segments, branch points). Every show is an **FX-engine
effect**: a small shader-like program the player runs once per LED per frame. The
`splanc-agent` hub is your connection to EVERY player on the LAN: it finds them
(mDNS, players remembered from earlier runs, a LAN sweep), opens one connection
per player on first use, and fans each tool out to the players you pick.

## Authoring rule: rate knobs are integrated, never multiplied by `time`

`fract(led.s - time * speed)` looks fine in a preview, but moving the `speed`
slider rescales all the elapsed time, so the effect jumps (by Δspeed × time:
whole cycles after a few minutes of uptime). Keep a `state` phase per rate and
advance it in `update()`: `ph = fract(ph + dt * speed);`, then use `ph` in
`shade()`. Details and the oscillator / scroll / fixed-point forms:
`effect-language.md` § Rate controls. `compile_effect` warns when it sees the
pattern; fix the warning like an error. A literal rate on `time`
(`sin(time * 0.7)`) can't jump, but see the next rule.

## Authoring rule: effects run indefinitely — keep every `state` bounded

Effects run for days and months. A `state` that `update()` only ever grows
(`ga = ga + gimbal * dt;`) stalls: once it is large, `dt * rate` falls below
float precision and the effect freezes (after ~10 days at 0.15/s, or at once
after one long frame); a `fixed` one wraps and jumps. Wrap every advanced value:
`ga = fract(ga + gimbal * dt);` (used through `sin(ga * 6.2832)`/`fract`, the
wrap is invisible), `mod(ox + dt * speed, 8.0)` for a noise offset, or carry the
whole cycles into a bounded offset when they matter. Raw `time` loses precision
the same way (1/32 s after ~3 days), so long-running motion comes from wrapped
phases too, on fixtures kept in step by `align_time` as well: there use
`phase_sync(ph, speed);` (exact, any speed, and a fixture that joins mid-show
lands in step; effect format 5) or `phase_step(ph, speed);` (format 4, fixtures
that start together).
`compile_effect` warns on unbounded accumulators. Details: `effect-language.md`
§ Run indefinitely and § Fixtures in step.

## Which players

Every device tool takes `players`: a player name, its id (MAC), a room name,
`"all"`, or a list. Without it, a tool targets the only player — or all of them
when they form one room — and asks you to choose when there are several rooms.
With several targets the result is one entry per player (`ok`, `result` or
`error`); a failure on one never hides the others' results, so report it.

## First, look

1. `list_players` (or the `splanc://players` resource): names, rooms, firmware.
   It is fast and trusts what the hub remembers (`checked` says how each player
   was confirmed); `refresh_players` looks again thoroughly. No players → ask the
   user for the player's address and `add_player`. Players are tracked by device
   id: one that rebooted onto a new IP is found again by itself (it shows
   `checked: "unreachable"` with the reason until then), so there's no need to
   `add_player` it again. A player with
   `tls: CHANGED…` is refused: its certificate differs from the one first seen
   for it. Tell the user; call `trust_player` only if they confirm they
   factory-reset that player (otherwise another device may be answering as it).
2. Several players and no rooms, and the user speaks of rooms ("the living
   room", "the shelf")? Ask which fixture is where — `identify_player` blinks one
   so they can tell — then `set_room {room, players}`, and `set_fixture_pose` to
   place each fixture in the room (metres, +Y up; ask, don't guess). Rooms and
   poses persist in the hub. Better than guessing: the Splanc app's **Room
   localization** (Maps ▸ Localize room) films several mapped fixtures at once
   and solves their poses; it writes them to each device (and through a bridge,
   to the hub). Poses a device reports this way show up here automatically —
   suggest it when the user has two or more mapped fixtures.
3. Read `splanc://fixture/summary` (one player) or `splanc://room/<room>` (every
   fixture in the room's shared frame: per-fixture and combined bounding boxes).
   Read `splanc://player/<id>/fixture/map` / `topology` only when an effect needs
   the actual geometry (see `geometry.md`). If the user wants the map in other
   show software, `export_map {format: "csv"|"lxf"}` returns a TouchDesigner
   CSV or a Chromatik `.lxf` (filename + content) to save for them.
   To SEE a fixture (or a whole room with its poses), `plot_fixture` returns one
   PNG with front / side / top / isometric views (+Y up, LED index hints, mapped
   dots vs interpolated rings) plus the numbers. Use it to check a map, or poses
   after `set_fixture_pose`, before writing geometry-dependent effects.
4. Read `splanc://effect/active` (or call `list_uniforms`): which effect is
   running and what its knobs are.
5. LED groups: the summary's `groups` (null when none) shows the fixture's named
   parts (`core.face1`, `tips.tip3`, ...). `get_groups` reads them, `suggest_groups`
   proposes some from the shape (it writes nothing), `set_groups` writes them
   (ask before replacing or deleting the user's groups), and
   `plot_fixture {color_by: "group"}` shows them. Effects query them with
   `in_group("p")`, `group_index`, `group_count`, `group_t`, `group_child_t`
   (`effect-language.md` "Groups"; `geometry.md` "Finding and defining groups").

## Changing the mood — prefer uniforms

Most requests ("warmer", "calmer", "more rain") are a **uniform change on the
effect already running**, not a new effect. Uniforms are addressed by NAME; the
bridge checks width and range and tells you the declared names if you miss.

- `set_uniforms {values: {tint: [1, 0.5, 0.2]}}` — instant.
- `ramp_uniforms {targets: {rain: 0.8}, seconds: 20}` — a smooth glide; the bridge
  streams the steps and commits the end value once. Use this for anything a person
  will watch change. With several players they all glide together.
- `commit: true` persists values across reboots — only when the user wants the
  change to stick (flash wear).
- `set_brightness {level}` is global output brightness (runtime-only).

## Saved looks: keypoints

A **keypoint** is a named set of uniform values for one effect: a look the user
(or you) liked, stored ON the player, so the Splanc app's Show Mode and every
agent see the same ones. The player itself moves between them in parameter space:
numbers glide, colours blend (`color_mode: "hsv"` keeps them saturated — red to
blue passes through magenta, not grey), and toggles/dropdowns snap to the
heaviest look.

- **"Save the look as a keypoint"** → `save_keypoint {name: "dusk"}` stores the
  CURRENT values. Pass `values` to store a look without showing it first. A name
  that already exists is overwritten, so `list_keypoints` first and ask before
  replacing one you didn't make. Max 16 per effect, names up to 32 bytes.
- **"Go back to dusk"** → `recall_keypoint {name: "dusk", seconds: 10}`. Prefer
  a morph (`seconds` > 0) for anything a person watches; 0 jumps.
- **"Morph between moods"** / "somewhere between calm and storm" →
  `blend_keypoints {weights: {calm: 0.7, storm: 0.3}, seconds: 15}`: a position
  between known-good looks — safer than inventing new values, because every
  input is a look someone approved. Weights are normalised; up to 4 keypoints.
- Start a mood request by reading `splanc://effect/active` (it lists the
  effect's `keypoints`): if a saved look matches the ask, recall or blend it
  instead of hand-setting uniforms.
- Blends and recalls are live-only; `commit: true` makes the result survive a
  reboot. A blend never creates a keypoint — save explicitly when the user likes
  the result.
- `stale: true` marks a look saved against an older build of the effect; it
  still recalls by uniform name (renamed or removed uniforms are skipped).
- `delete_keypoint` only when the user asks; keypoints are theirs.
- Older firmware without the `keypoints` feature answers with a clear error: fall
  back to `ramp_uniforms`.

## A new scene or mood: the effects library first

The installation keeps a library of effects that worked before (what each looks
like, tags, its uniforms), and it grows with every deploy. Before writing an
effect:

- `search_effects {query: "slow warm cosy fireplace"}` — keywords for the look,
  mood, colours and motion (add synonyms); no query lists everything, most used
  first. Rows are compact; `get_effect {id}` reads one in full (source, uniforms,
  measured frame cost).
- **One fits** → `deploy_effect {library_id}`, then tune it with uniforms.
- **One is close** → `duplicate_effect {id, name}`, adapt the source (preview it),
  deploy it, and `update_effect {id: <copy>, source, description, tags}`. Reading
  entries is also how to reuse a technique, a palette or a motion that worked.
- **Nothing fits** → write a new one (below), and give the deploy (or a
  `save_effect`) a rich `description` — what it looks like, the mood, when to use
  it — and `tags`: that is what the next search matches. Deploys without one are
  kept with `needs_description`; fill those in with `update_effect`.
- `delete_effect` only when the user asks; the library is theirs.

## Motion sensor (players with an IMU; feature `sensors`)

- `read_sensors` says whether the player has a motion sensor (`status`:
  `running` / `absent` / ...) and, when running, its orientation (`euler_deg`,
  `tilt_deg`), the `gravity_down` vector, `shake` and tap/shake counters.
  `samples: 20, interval_ms: 100` gives a 2 s series (e.g. "shake it now").
- Effects get the same values as uniforms bound BY NAME: declare
  `uniform vec3 imu_gravity = 0.0, -1.0, 0.0;` (unit down, map frame, +Y up),
  `imu_quat` (vec4 w,x,y,z), `imu_euler` (vec3 roll,pitch,yaw rad),
  `imu_lin_accel` / `imu_accel` (vec3, g), `imu_gyro` (vec3 rad/s),
  `imu_shake` (0..1), `imu_tap` / `imu_shake_count` (counters: react when the
  value changes, in `update()`). Without a sensor they are plain knobs, so the
  effect previews and can be driven by hand. See `examples/imu_tilt.fx`.
- Make the rock drive the lamps (a "magic rock" is a small Splanc with an IMU,
  in the same mesh; it publishes its IMU as topics, nothing to set up): deploy
  an effect on the lamps that should react, not on the rock, subscribing with
  `topic "..."` after the uniform's range:
  `uniform vec3 g : topic "imu/gravity" = 0.0, -1.0, 0.0;`,
  `uniform float s : 0.0 .. 1.0 topic "imu/shake" = 0.0;` (also `imu/quat`,
  `imu/gyro`, `imu/lin_accel`, `imu/tap`, `imu/shake_count`), plus
  `uniform float age : 0.0 .. 1000000.0 topic "imu/gravity" age = 0.0;`
  (seconds since the newest value: dim or fall back past ~1 s). A lamp with its
  own IMU reads its own. Rates: ≤ 20 Hz while the rock moves, 2 Hz at rest, one
  hop by default. Any driver can publish too (`export float x : topic
"name";`), and every member has `mesh/peers` (count of neighbours) and
  `mesh/nearest` (vec4: direction in the fixture frame, distance in m, -1 when
  unknown). Topic names: lowercase `a/b`, ≤ 23 chars.
- The mesh, end to end (firmware with `mesh_topics`; through one meshed lamp, the
  gateway, also for lamps only the mesh reaches):
  1. `get_mesh`: every member's `node`, `name`, `capabilities` (`imu`, `driver`,
     ...), `programs` (deck A/B effect ids, the driver) and `topics`. The rock is
     the member with `imu`.
  2. `deploy_driver` with `nodes: [<rock node>]` and a `name` for a derived value
     (`export float spin : topic "rock/spin";`); `deploy_effect` with `nodes:
[<lamp nodes>]` for the subscriber effect. No `players` needed.
  3. `publish_topic` with `nodes: [<rock node>]`: `scope: "mesh"` when a lamp is
     more than one hop away, `hz` (≤ 50; 0 stops it), `prefix` (≤ 4 bytes keeps
     all seven IMU topics in one packet; subscribers then name `"rock/imu/..."`).
     Settings not given go back to the defaults (20 Hz, one hop, no prefix).
     `publish_topic` with `name` and `values` sets a topic on every lamp by hand
     (a cue for effects that follow it; a real publisher overwrites it).
  4. `list_topics`: per topic its publishers, the lamps whose effect binds it
     (deck, effect, age) and where it is heard (rate, loss, latency). A
     subscriber with "none yet" hears no publisher: check scope and the name.
- Scenes (firmware with `mesh_scenes`): a cue-able "who shows what" for the whole
  mesh. `set_lamp_set` names members (`get_mesh` nodes), e.g. "ring". `save_scene`
  with entries, most specific first: `{nodes: [<rock>], source: <publisher look>}`,
  `{lamp_set: "ring", library_id: <follower>, transition_ms: 2000}`, `{library_id:
<glow>}` (no target: everyone else). It stores each effect and the scene on every
  lamp and says which nodes each entry reaches. `cue_scene` switches them all from one
  instant; a lamp that joins later picks up its entry by itself. `list_scenes` shows
  them. A manual effect change on a lamp ends the scene there. Drivers are not part of
  a scene: deploy the publisher's driver once with `deploy_driver`.
- `calibrate_sensors level` when the user says "this is upright"; `gyro_bias`
  after the fixture has sat still a few seconds. Both need it held still: ask
  first.

## Time of day (players with a wall clock; feature `wall_clock`)

- `get_clock` says whether the player's clock is set and in which zone;
  `set_clock` sets it (the bridge and the app also push it on connect).
- Effects read the lamp's LOCAL time as uniforms bound BY NAME:
  `uniform float clock_day : 0.0 .. 1.0 = 0.5;` (seconds since midnight / 86400:
  0.25 = 06:00, 0.75 = 18:00; the one to use for daylight curves),
  `uniform vec4 clock` (hour, minute, second, weekday with Sunday = 0),
  `uniform vec3 clock_date` (year, month, day) and `uniform float clock_valid`
  (0 while the clock is unset; the others then keep their defaults).
- Never compute time of day from `time` (seconds since the effect started).
- Sound (boards with a mic, e.g. splanc.mini): `uniform float audio_level`,
  `audio_peak`, `audio_onset` (0..1, AGC'd: 0 = quiet, 1 = the recent loud level;
  onset spikes on hits) and `uniform vec4 audio_bands_lo` / `audio_bands_hi`
  (8 log bands 50 Hz-8 kHz, 0..1 each). They keep their defaults with no mic.
- Schedules (feature `schedule`): the lamp runs its own rules ("07:00 weekdays:
  turn on", "30 min before sunset: crossfade to a stored effect").
  `list_schedules` reads them; `set_schedule` adds rules (omit `id`); changing a
  rule (its `id`), `replace`, or `delete_schedule` needs the user's OK first
  (`overwrite: true` / `confirmed: true`). An effect rule needs an effect STORED
  on the lamp. Sunrise/sunset rules need the lamp's location, set once from the
  Splanc app.
- Loops (feature `loop`): a playlist of STORED effects the lamp plays by itself,
  each for `duration_s` with a crossfade between them (up to 16 entries, 4
  loops per lamp, 16 stored effects: `list_stored_effects` shows what is
  stored and the free slots). `list_loops` reads them and the one playing;
  `set_loop` adds one (omit `id`; entries may bring `library_id` / `source`,
  stored first); changing a loop (`id` + `overwrite: true`) or `delete_loop`
  (`confirmed: true`) needs the user's OK first. `play_loop` starts it now,
  on several lamps from one shared moment (they show the same entry
  together), or `stop` / `skip` / `pause` / `resume`. To play it on a timetable:
  `set_schedule` with `action: {type: "loop", loop_id, until: "23:00"}` (the
  stop is a second rule in the same time block). Changing the effect by hand
  pauses a loop for 15 min.
- The in-app editor previews them from the phone's clock (with a "Preview
  time" slider). `preview_effect` does not: pass them explicitly, e.g.
  `uniforms: {"clock_day": 0.27}` for a 06:30 frame. See
  `examples/daylight.fx`.

## Other I2C sensors: write a driver (feature `drivers`)

- `scan_i2c` lists the addresses that answer on the player's sensor bus. Match
  them to a part (and ask the user which module they wired), then read its
  datasheet.
- `deploy_driver {source, interval_ms}` loads a DRIVER: the effect language with
  `void poll()` instead of `shade()` and `export float|vecN name "unit";` outputs.
  `i2c_write(addr, reg, val)`, `i2c_read8/i2c_read16/i2c_read16s(addr, reg)` (all
  int; a read returns -1 on a bus error) talk to the part. Configure it once
  (guard with a `state` flag), then read and convert to physical units into the
  exports. Every export drives any effect uniform OF THE SAME NAME, live — name
  them for the effect (`lamp_temp`, `ambient_lux`).
- Poll slow sensors slowly (100–1000 ms); one driver runs at a time;
  `driver_state` shows its live exports and errors; `remove_driver` stops it.
- An IMU (MPU-6050) is driven natively — don't write a driver for it.

## Known modules: the peripheral registry

- Before writing a driver, `find_peripheral` (by `i2c_address` from `scan_i2c`, by
  USB vid/pid, by `query`, or with `players` to scan and check ID registers). A hit
  has a reference driver: `deploy_peripheral_driver {id, i2c_address}`.
- A module with its own MCU (splanc.touch: ATtiny1616) is programmed from the lamp:
  `flash_peripheral {id, image_path, tx_pin}`. First have the user wire the module's
  UPDI pad to a free header GPIO (P4 dev kit: 22) plus 3V3 and GND, and unplug it
  from the I2C bus. Then reconnect it on I2C and deploy its driver.
- Updating a module that has a bootloader (splanc.touch from end-of-line image 1.1 on):
  `update_peripheral {id, image_path: <app .bin>, i2c_address}` over the Qwiic bus, no
  probe. A failed or cut update leaves it in its bootloader at the same address: rerun.
- Several identical modules on one chain (splanc.touch, firmware 1.1+): no soldering.
  Have the user plug in ONE new module (it answers at 0x30), then
  `set_peripheral_address {id, from: 0x30, to: <free>}`, then the next. A lamp runs ONE
  driver at a time: for several modules, write one driver that reads every address
  (`peripherals/splanc.touch/examples/two_touch.fx`) and `deploy_driver` it.
- No hit: write the driver with `deploy_driver`, keep every setting in an
  `int cfg_<name>() { return N; }` function, and once it works offer to propose it
  upstream (peripherals/CONTRIBUTING.md in the splanc repository).

## Wi-Fi rejoin policy / forward-deployed units (feature `wifi_policy`)

- `get_wifi_policy` reports the mode, whether the player is joined or searching
  (next scan, how long the network has been unseen) and `ota_pending`.
- `set_wifi_policy {mode}`: `auto` (default; backoff rescans up to `scan_cap_s`,
  indefinitely; slowing to `sparse_interval_s` after `decay_after_h` hours unseen
  is opt-in, `0` = off by default), `fixed` (every `interval_s`), `manual` (only on
  `rejoin_now`), `offline` (no AP at the venue: Wi-Fi radio off, also after
  reboots; the show keeps playing). Unset fields keep their value.
- Before `manual` / `offline`: make sure `ota_pending` is false — confirm any
  pending firmware update first, while the player is online. The player refuses
  otherwise (`refused: "ota_pending"`); report that. Pass `force: true` only when
  the user explicitly says to go anyway.
- `offline` keeps the Wi-Fi credentials (switching back to `auto` rejoins), but
  this bridge loses the player: changing it back needs Bluetooth (the Splanc
  app) or the wired console. Confirm with the user before going offline.

## Lamp power and ON/OFF transitions (feature `power`)

- `set_power {on}` / `{toggle: true}` switches a lamp on or off. Off = LEDs dark
  and the effect paused; the lamp stays connected, so `set_power {on: true}`
  brings it back. Prefer it over `set_brightness 0`. The lid's touch sensor
  toggles the same state; `get_power` shows what changed it last.
- `set_transitions {on, off, boot}` picks how it turns on / off: `fade` (the safe
  default), `cut`, or an effect (`library_id` from `search_effects`, or
  `source`), optionally at a saved look (`keypoint`) or `uniforms`. Good
  transition effects declare `uniform float power;` (0 -> 1 turning on, 1 -> 0
  turning off: one effect serves both directions) and stay cheap. `boot`: `last`
  (default), `on` or `off`.

## Writing a new effect

1. Write the source (language: `effect-language.md`; knobs: `uniforms-and-ui.md`;
   using the fixture's shape: `geometry.md`; starting points: `examples/`).
   Write it cheap from the start: the player has no FPU, every opcode costs
   ~70 cycles of dispatch, and a float `sin` ~570, `pow` ~1,800, `hsv2rgb`
   ~1,300, against ~8,000 cycles per LED per frame at 500 LEDs. Do per-LED maths
   in `fixed` (`fixed()` around every literal), keep phases as `state fixed` in
   turns advanced in `update()`, and use `sin`/`cos`/`hsv2rgb` on fixed
   arguments (integer paths). The cost table and rules are under
   "Performance" in `effect-language.md`; `rainbow_spin.fx`, `plasma_fixed.fx`
   and `noise_field.fx` show the patterns.
2. `compile_effect {source}` — fix every diagnostic; check the uniform list. Each
   player compiles with the compiler matching ITS firmware (the hub fetches that
   firmware's bundle when it differs from its own).
3. `preview_effect {source, times: [0, 1.5, 3]}` — renders on the REAL map with the
   device's own VM; LOOK at the images. Is the effect visible across the fixture?
   Does it animate (compare frames)? Is anything clipped to black or white? With
   several players (or a room) you get ONE image per time of every fixture in the
   room frame, plus per-fixture stats.
4. `deploy_effect {effect_id, source, description, tags}` — estimates each player's frame cost
   first and reports it, but the estimate is uncalibrated and never blocks a
   deploy (it can read high or low; an over-budget estimate comes back as
   `estimate_note`, so always measure), then uploads and activates
   everywhere. With several players it loads the effect on every one first
   (the running effect keeps playing) and then starts it on all of them on
   one scheduled frame of their shared clock, so they start in step: no need
   to reach for `crossfade_to` just to start together. The result's `start`
   names anyone that couldn't be scheduled (older firmware starts on arrival,
   a player without a shared clock is timed from the hub) or failed; the
   others still start together. The hub remembers the previous effect per
   player.
5. `measure_effect {seconds: 5, rollback_on_overrun: true}` — on-device frame cost
   vs budget (mean/max ms and per-window means) and `current_fps`: the player
   autoscales each effect between 25 and 80 fps (cheaper = smoother). An effect
   slower than 25 fps runs at whatever rate it achieves (`lagging: true`,
   `achieved_fps`); the player never parks it. Over budget → it lags (and
   `rollback_on_overrun` rolls it back); simplify (see "Performance" in
   `effect-language.md`) and repeat from 2 if smoothness matters.
   Optimizing: iterate offline with `estimate_effect {source}` (instant, touches
   nothing). It returns the frame estimate and the top cost `findings` — what to
   change and about how many cycles per LED each saves; apply them first. Then
   deploy + `measure_effect` to confirm — when they disagree, trust the
   measurement.
6. Report what you changed and which uniforms the user can now tweak.

`rollback_effect` restores whatever ran before your last deploy;
`set_effect {effect_id: "off"}` blacks out the effect.

## When the fixture doesn't look like the preview — the FX debugger

Firmware with the `fx_debug` feature lets you pause and inspect the effect engine
on the device (design: docs/design/fx-debugger.md):

1. `compare_with_preview` — pauses the engine, steps ONE frame and replays it on
   the host with the same VM, program, uniforms, state, buffers and per-LED
   inputs, then diffs every LED. Read `verdict` + `findings`:
   - `engine`: the device computed something else from the same inputs (a
     VM / JIT / firmware bug) — `locals` shows the first divergent LEDs' VM
     locals, device vs host, and a `JIT:` finding when the device's JIT and
     interpreter disagree. Report it as a firmware bug with that evidence.
   - `inputs`: the preview feeds shade() different LED positions / topology /
     uv / LED order than the device (e.g. 24-bit stored positions, a sparse map
     indexed differently). The input-driven `locals` name what the difference
     moves — fix the effect to be robust to it (avoid floor/step/hash on raw
     positions) or the map.
   - `output_stage`: brightness / the colour LUT change the strip's colours;
     the wire colour order is always listed (swapped hues = the strip's real
     order differs).
   - `match`: the engine is faithful — look at the physical side.
2. Test a hypothesis on the paused frame: `snapshot_fx {led: N}` re-runs one LED
   and returns its VM locals (named, since you deployed the source this
   session; else pass `source`), `include: ["inputs", "buffers"]` adds per-LED
   inputs and buffer values; `step_fx {to_time: T}` renders exactly the frame
   at effect time T (or `{frames, dt}`) so you can line it up with
   `preview_effect {times: [T]}`.
3. `resume_fx` when done. A paused fixture also resumes on its own after
   `hold_seconds` (default 120) or a few seconds after you disconnect.

## Changing effect without a hard cut — crossfade

When the user is watching (a mood change, a show), switch effects with
`crossfade_to {effect_id, source, seconds: 8}` (or `{library_id}` for a library
entry) instead of `deploy_effect`: the
new effect is loaded on the player's idle FX deck and the device blends into it
(`curve`: ease (default) / linear / ease_in / ease_out; `color_mode`: rgb or hsv).
Several players fade together on one clock. It checks frame cost like
`deploy_effect`; both effects render during the fade. The outgoing effect stays
loaded, so `rollback_effect {seconds: 3}` fades back to it — even one the user
started from the app. `list_decks` tells you which deck is live; uniform and
keypoint tools follow it. Deck B doesn't survive a reboot (deck A's effect comes
back), so for a permanent change finish with `deploy_effect`, or say so. Use
`crossfade_to` for a blend; for a plain switch that starts in step, `deploy_effect`
already does that.

## Without MCP: the CLI

The same hub runs one tool per invocation and prints JSON (exit 1 on an error
or when every targeted player failed, 2 when only some did):
`splanc-agent list-players`, `splanc-agent ramp-uniforms rain=0.8 --seconds 20
--players living`, `splanc-agent preview-effect --file fx.fx --out /tmp/p`,
`splanc-agent deploy-effect calm --file calm.fx`, `splanc-agent save-keypoint
dusk`, `splanc-agent recall-keypoint dusk --seconds 10`, `splanc-agent
blend-keypoints calm=0.7 storm=0.3`, `splanc-agent skill <file>`;
`splanc-agent help` lists the commands, `splanc-agent tools` every tool. No
players found → pass `--host <ip>` (repeatable; it also skips the discovery
wait). Progress lines go to stderr, the JSON to stdout. (Not installed: `npx -y
https://splanc.io/agent/splanc-agent.tgz <command>` — but npx re-downloads the
bundle on every call, so for more than a couple of calls install it once with
`npm i -g https://splanc.io/agent/splanc-agent.tgz`.) The hub remembers players
it reached, so after the first call each one costs a single connection (~1 s on
the player's small chip); `list-players` from memory costs none.

**From the cloud.** If your Splanc tools come from a connector (a remote MCP
server at a relay URL ending in `/mcp`) rather than a local command, you are
reaching the user's lights through their Splanc bridge: a computer on their
network running the same hub. The tools and resources are the same; players are
what the bridge sees; `add_player` takes addresses as seen from the user's LAN.
An error saying the bridge is offline means the bridge isn't running or has no
internet: tell the user, don't retry in a loop. A user without a bridge can set
one up: docs/guides/cloud-agent.md in the Splanc repository.

## Textures

Effects that declare `texture vec3 img(W, H);` can be fed live frames:
`list_textures`, then `stream_texture {tex_index, source: {kind: "gradient", ...}}`
(solid / gradient / noise / raw RGBA frames), and `stop_texture` when done.

## Limits and etiquette

- The bridge cannot rewire, re-map or recalibrate the fixture (LED counts, GPIOs,
  colour correction, mapping) — that is the user's job in the Splanc app. Say so
  instead of looking for a workaround.
- `set_device_name` renames the player (and its Bluetooth name). Only after the
  user explicitly asks; pass `confirm: true`.
- There is no LAN authentication: anyone on the network can drive the player.
  Don't advertise the bridge beyond the user's machine.
- Room-frame poses are kept by the hub until the firmware can hold them
  (`fixture_pose` feature): previews and room summaries use them, but on older
  firmware an effect still sees `led.pos` in its own fixture's frame — design
  room-spanning effects per fixture there, and say so.
- A multi-player deploy puts the players on one effect clock when their firmware
  supports it (`time_base`); otherwise the result says "time base unsupported" and
  their animations drift apart — fine for ambient looks, not for chases that run
  across fixtures.
- An error naming the firmware version (`doesn't support this`) means the player
  is older than the feature; tell the user to update the firmware in the app.
