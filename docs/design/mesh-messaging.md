# Mesh messaging: topics, neighbours and scenes

> Background for developers. To use this feature, start with [Mesh networking](https://fughilli.github.io/splanc/docs/network/mesh.html).

Status: design (2026-12-24). Part A (topics, neighbours, IMU as the first publisher) is
implemented in #1543. Parts B (scenes) and C (agent tools) are proposals awaiting the
owner's review of their shape.

The owner's direction (2026-12-24): IMU-over-mesh should not be purpose-built. The mesh
should carry **generic publish/subscribe** and **topological primitives** (send to or
receive from a neighbour, a neighbour's heading and distance). The "magic rock" is then
just another Splanc that publishes its IMU, and the other lamps run effects that subscribe
to it. All of it must be doable by talking to the agent. Different subsets of the mesh
should be able to run different programs in sync, as a cue-able **scene**.

This replaces the purpose-built `mesh_imu_*` sharing first drafted in #1543
([sensor-core.md](sensor-core.md) §6.1).

## 1. What already exists (and what this reuses)

| Piece | Where | Reused as |
|---|---|---|
| Uniform pool: fixed sensor/clock entries plus 8 dynamic named entries, bound to an effect's uniforms by name at load, written each frame before `update()` | `firmware/player_app/uniform_pool.rs` | The **one local value store**. A topic is a pool entry. |
| Driver `export`s published into the pool | `driver_ffi.rs` `lm_drv_publish` | How an **fx program publishes** |
| OSC latest-value mailbox drained at the frame boundary | `ffi.rs` `lm_osc_post`/`lm_osc_drain` | The pattern for mesh input |
| Topology gossip: every member's room pose, radio neighbours (RSSI, delivery %), measured ranges; every member keeps every peer's copy | `firmware/mesh/src/topo.rs`, `MeshStack::peer_topo` | Neighbour heading and distance |
| FTM link ranging, 16-RTT mean, sigma 0.06-0.23 m, per-boot offset up to 2.6 m, **off by default** | `ranging.rs`, [mesh-ftm.md](mesh-ftm.md) | Distance when present |
| M6 scene message (deck A/B blobs, `apply_at`, catch-up) | `Port::Scene`, `mesh_blob.rs`, [mesh-m6.md](mesh-m6.md) | Carrier for scene cues (part B) |
| Mesh group ids (u8, up to 8 per member, persisted, unused by app and agent) | `firmware/mesh/src/groups.rs` | Scene targets (part B) |
| Proposed `peer_*`, `send`, `receive()` built-ins | [fx-mesh-state-and-agents.md](fx-mesh-state-and-agents.md) Part 2 | Per-peer messaging (later; needs opcodes) |

## 2. Part A: topics

### 2.1 Model

- A **topic** is a name and a value: 1 to 16 `f32`s. Every FX type maps onto it:
  float (1), `vecN` (N), quat (4), int and bool (1, as the VM holds them), `mat3`/`mat4`
  (9/16), small arrays (up to 16).
- Names are `[a-z0-9_/]`, 1-23 bytes (they fit the pool's and OSC's 24-byte name), for
  example `imu/quat`, `beat/bpm`, `rock/spin`.
- **Last-value semantics.** A receiver keeps the newest value of each topic and its age.
  It never queues, the same as OSC and live moves. A stream is just a topic published
  often. Events (a tap) are counters: a subscriber sees the count step.
- A topic is **time-stamped with mesh time** at the publisher (M4; members agree to 90 us).
  The receiver computes the age (`now - stamp`) and the end-to-end latency from it.
- **One namespace, local first.** A lamp's own publisher of a topic (its native IMU, its
  driver) wins over the same topic heard on the mesh. A lamp with no IMU therefore
  follows the rock's `imu/*`. To make a lamp that has its own IMU follow the rock, the
  rock publishes under a prefix (`rock/imu/quat`, the publisher's `prefix` setting).
- **Several publishers of one topic:** the newest sample wins (per origin, a sequence
  number drops stale or duplicate copies). `list_topics` shows every origin.

### 2.2 Who publishes

1. **Firmware sources.** The native IMU publishes `imu/quat`, `imu/gravity`,
   `imu/lin_accel`, `imu/gyro`, `imu/shake`, `imu/tap`, `imu/shake_count` (the existing
   `imu_*` pool entries under topic names). It is paced: 20 Hz while moving (50 Hz cap), a
   500 ms keepalive at rest, and a tap or shake goes at the next slot. Beat (#1477, see
   §2.8) and OSC input are the next sources.
2. **FX programs.** A driver `export` with a `topic` annotation is published:
   `export vec3 spin : topic "rock/spin";`. It is written in `poll()`. The host already
   copies exports into the pool after each poll, and the mesh sends what changed at the
   topic's rate. Effects cannot `export` today; when they can, the same annotation
   applies (an effect export is written in `update()`, once per frame). This needs a
   manifest change that older firmware skips safely, so it is not in part A.
3. **Topology** (local only, never sent): `mesh/peers` and `mesh/nearest` (§3).

What goes on air is chosen per member: `MESH TOPIC pub <name|prefix*> [hz]`, and from
the agent in part C. Defaults: the native IMU publishes when the mesh is on and an IMU is
present; a driver's topic exports publish when the driver loads.

### 2.3 How an effect subscribes

A uniform annotation binds it to a topic:

```glsl
uniform vec4  q     : topic "imu/quat" = 0, 0, 0, 1;  // the rock's orientation
uniform float taps  : topic "imu/tap";                // steps on every tap
uniform float age   : topic "imu/quat" age = 1e6;     // seconds since the last sample
uniform float spin  : -10 .. 10 topic "rock/spin";    // a range still makes a slider
```

Why a uniform annotation, not new syntax or built-ins (evidence from the compiler and VM):

- **No VM cost and no bytecode change.** A bound uniform is one `LoadUniform` per read
  plus a few stores per frame (sensor-core.md §6 "Cost"). A built-in is a new opcode
  touching ~7 linked places (enum, decoder, VM, compiler, disassembler, `opt.rs`, JIT),
  and at ~54 cycles of dispatch per op it is no cheaper.
- **Older firmware degrades gracefully.** The annotation is one `"topic"` field in the
  manifest JSON, which older firmware's scanner ignores. The uniform then stays at its
  default (or its slider), so the effect still runs. No format bump; the same reasoning
  that chose named uniforms for sensors in sensor-core.md §6.
- **Previews and manual control keep working.** The web preview runs the same VM; a
  topic-bound uniform previews at its default or slider value, and the editor can feed
  a fake source the way `clockUniforms.ts` feeds the clock. OSC can set it too.
- **The binding is already generic.** The pool binds any dynamic name to a uniform of
  the same name. The only gap is that a uniform name must be an identifier, and topic
  names have `/`. The annotation maps the identifier to the topic.

The old fixed names (`imu_quat`, `mesh_imu_*`) keep working: `imu_quat` is the local
entry of topic `imu/quat`. The `mesh_imu_*` names from the first draft of #1543 are
dropped (never released).

### 2.4 Wire format (`Port::Topic = 29`)

The port first reserved for the IMU sample becomes the topic port. Big-endian, like the
rest of the mesh layer:

```text
0     version (1)
1     flags: bit 0 stamped (mesh time valid), bit 1 synthetic (test injection),
             bits 2-3 scope (0 local: one hop; 1 mesh: relayed)
2     seq u16 (per publisher; loss and staleness)
4     stamp u32 (mesh time, low 32 bits, us)
8     n u8 (records), then n records, each:
        name length u8 (1..=23), name bytes,
        kind u8: high nibble type (0 = f32 values), low nibble count-1 (1..=16 values),
        values (count x f32)
```

- A packet carries several topics from one publisher (the IMU's seven topics are 158 B,
  under the 192 B app payload).
- Decoders reject NaN values and unknown versions or types, and accept trailing bytes.
- Names travel in full (no hash table to keep in sync). A receiver that has never heard
  of a topic can still store it, and `list_topics` shows real names.

### 2.5 Receive path and limits (C6 RAM)

- The mesh tick decodes topic packets and posts each record into a **topic mailbox**
  (latest value per name, 8 entries, a lock-free try-lock). The render task drains it
  at the frame boundary into the pool, under the player mutex, the same place the OSC
  mailbox drains. A full mailbox keeps the newest values, and a busy one is retried on
  the next tick, so nothing blocks either task.
- The pool's dynamic entries carry each topic's value, width, stamp and origin. A
  subscriber's `age` uniform reads the stamp. Capacity: 8 dynamic entries today. It grows
  to 16 only if the boot-heap gate allows (each entry is ~92 B static; the gate leaves
  ~5 KB spare at the calibration image, c6-boot-heap-budget).
- Mesh-side state (publisher pacers, per-origin seq and stats) is inside the heap-allocated
  `Mesh`, allocated only while the mesh is on: no boot-heap cost.
- Per-deck bindings stay at 12 (`MAX_BIND`).

### 2.6 Rates, airtime and control priority

Topic traffic must never starve control (effect cues, live moves, membership):

- Port 29 is **bulk class** (ports >= 23). Control ports are `HIGH_PRIORITY`: the outbox
  sends them first and evicts bulk first, live moves keep 2 outbox slots free, and bulk
  sends are at least 20 ms apart. That caps a member at 50 topic packets/s in total.
- Per topic: a rate (default 20 Hz, max 50 Hz) and on-change sending with a keepalive
  (500 ms), so an idle publisher costs about 2 packets/s.
- **Scope decides the airtime.** The mesh floods: every member relays a mesh-scope packet
  once, to each of its live neighbours, as acked unicasts. So a relayed stream costs
  about N x (N - 1) transmissions per sample. A local-scope stream costs N - 1.

Estimated airtime for one publisher at 20 Hz, ~200 B on air per copy, ~0.45 ms per acked
6 Mb/s unicast (to be replaced by the rig measurement, §5):

| Nodes (all in range) | Local scope (N-1 copies) | Mesh scope, flooded (N(N-1) copies) |
|---|---|---|
| 3 | 1.8 % | 5.4 % |
| 6 | 4.5 % | 27 % |
| 10 | 8 % | 81 %, unworkable |

So **local scope is the default**: a stream goes one hop, hop limit 0, never relayed.
In a room, the rock is in range of every lamp. Mesh scope is opt-in per topic, for a lamp
out of range of the publisher. Relays then coalesce latest-wins per (origin, topic), the
way the gateway coalesces live moves. Budget rule: all topic streams together stay under
20 % of airtime on a 10-node mesh, for example 2 publishers at 20 Hz local scope, or 1 at
50 Hz.

The first draft of #1543 relayed the IMU sample mesh-wide. That was fine on a 3-node rig
and would not scale, which is why local scope is the default.

### 2.7 Inspection

- Console `MESH TOPICS`: one line per topic: name, width, origin, rate, age, received,
  lost, latency percentiles, and what this member publishes.
- The same rows, as member records (§5), back the agent's `list_topics` through the gateway.

### 2.8 Beat over the mesh (#1477) as a publisher

#1477 pools beat tracking across fixtures with its own port (28) and gossip records
(Onsets, Model) sent one hop at 4 Hz. Under this design:

- Its **outputs** become topics: `beat/bpm`, `beat/conf`, `beat/count`, and `beat/phase`.
  The phase should travel as an oscillator segment (anchor time, beat, period), not a
  sampled float, so receivers evaluate it at their frame time. That is one more value
  kind (type 1 = phase segment) in §2.4. Its four uniforms (`audio_bpm`,
  `audio_beat_phase`, ...) become the local entries of those topics, as `imu_*` do.
- Its **algorithm-internal gossip** (per-neighbour onset hops, the consensus model) is not
  last-value state. It can stay a private payload on its own port, or become local-scope
  topics with per-origin merge. The coordinator decides with #1477's author; #1477 is not
  edited here.

## 3. Part A: neighbours

What a member knows about its neighbours, and how good it is:

| Datum | Source | Measured or configured | Accuracy |
|---|---|---|---|
| Live one-hop neighbours (up to 8), RSSI, unicast delivery % | Wi-Fi link table, topology gossip | Measured | RSSI is EWMA 1/8; live = heard in 5 s |
| Distance to a neighbour | FTM link ranging | Measured, **off by default** (`MESH RANGE on`) | sigma 0.06-0.23 m (16-RTT mean); per-boot offset up to 2.6 m, partly fixed by `force_phase`; uncalibrated; indoor multipath unmeasured |
| Position and heading of a neighbour | Room poses set by the app/agent (`set_fixture_pose`), stored on each device, flooded in topology at cm resolution | Configured | As good as the localization (map error); only for posed fixtures in the same room |
| Last hop of a received packet, routing table | — | Absent | — |

Part A exposes this to effects as **local topics** (computed each tick from
`peer_topo`, posted through the same mailbox, never sent on air):

- `mesh/peers` (float): live one-hop neighbours.
- `mesh/nearest` (vec4): the nearest neighbour's direction in this fixture's frame
  (unit xyz) and its distance in metres. It uses the FTM range when ranged, else the
  pose distance. Without poses the direction is (0, 0, 0) and the distance falls back to
  the range alone; with neither, the distance is -1.

**Send to all neighbours / receive from a neighbour** is a local-scope topic: it reaches
exactly the one-hop neighbours, and a subscriber gets the newest value from any of them.

**Stubbed (needs the Part 2 built-ins in fx-mesh-state-and-agents.md):** a send to one
chosen peer, a `receive()` entry point with the sender's id, and per-peer arrays
(`peer_pos(i)`, `peer_id(i)`). These need new opcodes (a format bump), delivery
guarantees (ACKed hand-off, D-509) and the entry-point fix in `opt.rs`. That is a
separate PR; the topic port is the carrier they will use.

## 4. Part B: scenes

Owner decisions (D-956): scenes take over Show Mode cueing (a cue is a scene); each entry
uses a deck for its transition; scenes live in the effects library as their own kind;
what an entry targets is a **lamp set** (a mesh group id on the wire; the UI never says
"group").

A **scene** is a list of up to 6 entries. Each entry says what one lamp set, or named
members (node ids), or everyone else (neither) shows: a stored effect, its crossfade
(`transition_ms`, up to 10 min) and optionally a brightness. A lamp shows the **first**
entry that names it: its node, then a lamp set it is in, then an entry with neither. A
lamp no entry names keeps what it shows.

```text
scene "rock show"
  members [rock]   -> effect sc1f2e3d4c (the publisher's look), cut
  lamp set "ring"  -> effect sc7a6b5c4d (follows rock/spin), 2 s
  everyone else    -> effect sc0badc0de (a glow), 1.5 s
```

**How it is built.** Every member keeps the mesh's scenes and the effects they name; a
cue only says which scene and when.

- **Store.** `StoreScene` (ClientMessage 172, relayed) adds or replaces a scene in
  `/lfs/scenes.pb` (8 scenes, 1565 bytes at most, written atomically like the other
  files). An encoded scene is at most 190 bytes, so one `mesh_send` carries it. Each entry's
  effect goes first, with `mesh_send{inner: submit_effect{store}}` (feature `mesh_store`),
  under `sc<fnv8>` of its program: short, and the same on every member.
- **Cue.** `CueScene` (171, relayed) names the scene and a UTC anchor. Each member maps the
  anchor onto the mesh show grid (the same frame everywhere, as schedules do), picks its own
  entry, stages its stored effect onto deck B and glides to it over the entry's transition
  (sched_ffi's staged load, the same path as a schedule's effect rule). The load is
  persisted as the boot effect, and the file records the current scene, so a reboot comes
  back in the scene. The grid needs the mesh wall record (the gateway's show epoch and wall
  clock, which the app sets). A member without it (say, every lamp on its own SNTP clock)
  maps the anchor through its own wall clock instead: the same instant to within the clocks'
  error, but not pinned to one frame.
- **Joining mid-scene.** The gateway keeps the cued scene. When a member joins or rejoins,
  the catch-up sends it `store_scene` and `cue_scene` (anchor 0: at once) instead of the
  gateway's own look, so it picks **its own** entry. Known limit: a member that has never
  stored the scene's effects reports `SCENE_NO_EFFECT` and lists them as missing; saving
  the scene again sends them.
- **Manual changes end it.** A manual effect change on a lamp clears its current scene (no
  catch-up resends it). A loop or schedule that cues a scene does not count as manual.
- **Lamp sets** are mesh group ids, assigned through the gateway (`MeshAdmin.groups`) and
  kept on each member, so a member picks the right entry offline too. Their names live in
  the app and the agent.
- **Loops and schedules** sequence scenes: `LoopEntry.scene_id` and the schedule action
  `ScheduleScene`. Each member runs its own copy, so its own entry plays.
- `GetScenes` (173) answers `SceneState` (85): the ids, the current scene, this member's
  entry and effect, the anchor, effects it lacks, and with `id` that scene whole.
- Firmware feature `mesh_scenes`. Older firmware ignores the arms (no reply), and the app
  and agent check the feature first.

Code: //firmware/schedule `scenes.rs` (the model and file, no_std),
firmware/player_app `scene_ffi.rs` (arms, own entry, catch-up), main.cpp `scene_message`,
web `net/scenes.ts` (the shared model), agent `meshScenes.ts`.

## 5. Part C: agent tools

Built on two firmware pieces (feature `mesh_topics`):

- **Member records**, a device-log part (`DEVICE_LOG_MEMBER = 4`) read through the gateway
  like the member telemetry: fixed 40-byte records (firmware/player_app/member_record.rs,
  layout 1): IDENT (name, LED count, firmware word, capabilities), VERSION, one PROGRAM per
  loaded deck and the driver (effect id or driver name, hash), the schedule's RULES (per rule
  its id and a fingerprint, so an app can tell whether two lamps hold the same version; from
  firmware 1.20.0), the PUBLISHER settings, and one TOPIC row per topic published, heard (rate, loss, latency median) or subscribed (the
  decks that bind it, who set it, its age). A member answers 3 records per mesh page, so a
  typical member is 2-4 pages (about a second through a gateway behind controls). The P4
  front end does not serve it yet (it answers `unsupported`).
- **`set_topic`** (ClientMessage 170, relayed): `values` set a topic on the member as if
  heard (origin "control", never re-published; the next real value replaces it); `publish`
  replaces the member's publish settings (hz 0..50, scope, prefix ≤ 11 bytes). Topics that
  don't fit one packet take turns, the one sent longest ago first; the records give each
  topic's own rate and age. The member keeps these settings across a restart. No reply.
- A gateway shares `mesh_send{inner: submit_driver}` to the named members as a blob, like
  a group module; each loads it on arrival and answers (`submit_driver.name` is what the
  records report).

| Tool | New or changed | What it does |
|---|---|---|
| `get_mesh` | Changed | Per member: firmware word and pose (topology), and with `details` (default) name, version, LEDs, capabilities, programs per deck and the driver, topics published/subscribed/heard and the publish settings; `gateway_info` for the gateway |
| `list_topics` | New | The live graph: per topic its publishers (node, rate, scope, age), subscribers (node, decks, effect ids, who set it, age) and where it is heard (from whom, rate, loss, latency) |
| `publish_topic` | New | `values`: set a topic on members; `hz` / `scope` / `prefix`: their publish settings. `nodes` names members (the gateway only if its own node is named) |
| `deploy_driver` | Changed | `nodes` (+ `gateway`): through the gateway to members by node id, compiled once; `name` |
| `deploy_effect` | Changed | `nodes` (+ `gateway`): members by node id, also those the bridge has no connection to |
| `set_lamp_set` | New | Name a set of members (by node); each is told its lamp sets through the gateway |
| `save_scene` | New | Entries per lamp set, members or everyone else, from library effects or source: stores each effect, then the scene, on every member; returns which nodes each entry reaches |
| `list_scenes` | New | The gateway's scenes (each whole), the current one, lamp sets, and library scenes not on the lamps |
| `cue_scene` | New | Every member crossfades to its own entry from one anchor (`in_ms` ahead, default 1.5 s); `transition_ms` overrides |
| `mesh_send` | Changed | Relays every arm the firmware relays (web/src/net/mesh.ts `MESH_FIRMWARE_RELAYED`, checked against gateway.rs `RELAYED` by mesh_test), less the ones with their own tool |

Skill text (agent/skill/SKILL.md): "the mesh, end to end" is the recipe: find the member
with an IMU, deploy its driver and the subscriber effect by node, set its publication,
then check `list_topics`.

## 6. Worked example: the rock drives the lamps

The user says: "Make the rock drive the lamps: tilt it and the room follows."

1. `get_mesh`: the agent finds the member that reports an IMU ("rock") and the lamps.
2. It searches the effects library for one with a `topic "imu/gravity"` uniform. If there
   is none, it writes one:

   ```glsl
   uniform vec3  g   : topic "imu/gravity" = 0, -1, 0;  // the rock's down, unit g
   uniform float age : topic "imu/gravity" age = 1e6;
   vec3 shade(Led led) {
     vec3 up = -normalize(g);                          // tilt the rock, the light follows
     float lit = clamp(dot(normalize(led.room), up), 0.0, 1.0);
     float live = age < 1.0 ? 1.0 : 0.3;               // dim when the rock goes quiet
     return vec3(1.0, 0.5, 0.2) * lit * live;
   }
   ```

3. `deploy_effect` with `nodes` (the lamps). The rock's native IMU already publishes
   `imu/*` at local scope (20 Hz while it moves); `publish_topic {nodes: [rock], scope:
   "mesh"}` floods it to lamps further away. Optionally `deploy_driver {nodes: [rock]}`
   with `export float spin : topic "rock/spin";` for a derived value.
4. With part B: `save_scene` "rock show" (rock -> its driver, lamps -> the effect), then
   `cue_scene`.
5. `list_topics`: `imu/gravity` from the rock at ~20 Hz, age under 100 ms on every lamp.

## 7. Tests

- Host: topic codec, pacer, per-origin stats, mailbox, pool binding by topic, the
  compiler's `topic` annotation, a 3-node `wifi_p2p` simulation that a local-scope topic
  reaches neighbours and is not relayed.
- HITL (rig, asserting, D-648):
  - `mesh_imu_share`, rewritten on topics: a synthetic IMU on one member, an effect
    with `topic "imu/*"` uniforms on another; rate, latency, loss, freshness, stale
    after stop.
  - `mesh_topic_pub`: a driver on one member publishes `test/count` from its `export`;
    an effect on the others subscribes. Asserts rate, latency, loss and in-order counts.
  - `mesh_neighbour`: a local-scope topic reaches the one-hop neighbours with relay
    counters unchanged; `mesh/peers` and `mesh/nearest` read back as expected.
  - Each reports airtime (TX packets x size x rate) next to the estimate in §2.6.

Measured (hitl-rig-1, two C6s one hop apart on the rig AP's channel, meshdev image):

| Test | Rate at the subscriber | Loss | Latency on mesh time (p50 / p95 / p99 / max) | Airtime | Effect reads |
|---|---|---|---|---|---|
| `mesh_imu_share` (20 Hz, local scope, 30 s) | 19.3 Hz (607 of 607) | 0 | 9 / 15 / 22 / 71 ms | 1.0 % | 93 of 93 fresh (age ≤ 71 ms); age 2.5 s after the publisher stopped |
| `mesh_topic_pub` (a driver's `test/count`, 50 ms polls) | 19.3 Hz (603) | 0 | 9 / 15 / 22 / 42 ms | 0.7 % (25 B packets) | 93 of 93 fresh, counts in order; age 2.6 s after the driver was removed |

`mesh_neighbour` (three C6s, a fake IMU on one, 20 s per phase): one-hop packets reached
both neighbours (387 of 387 each), and each relayed 9 packets in the phase against 6
in a quiet phase with nothing published (background floods), so the topic packets were not
relayed. Flooded, each relayed 312-325 of the 387 and received 385-386. Airtime by the
model: 2.1 % one hop and 6.2 % flooded for three nodes, matching §2.6's 1.8 % and 5.4 %.
The subscriber's effect read `mesh/peers` = 2 and `mesh/nearest` = (0, 0, 0, -1): no
poses or ranges were set on the rig.

Latency runs from the read on the publisher to the subscriber's mesh tick; add up to one
frame before an effect's `update()` sees it. Airtime is the model in
`pi/hitl/harness/mesh_topics_core.py` (about 0.53 ms per acked 6 Mb/s copy of a 158 B
packet), a little above §2.6's 0.45 ms.

## 8. Plan

1. **(a) #1543:** this doc, topics, neighbours, IMU as the first publisher, the tests above.
2. **(b) Scenes:** §4 (D-956).
3. **(c) Agent tools:** §5, after (b)'s shape is agreed (`list_topics`, `publish_topic`
   and the `get_mesh` changes can land before scenes).
4. **Later:** effect `export`s, per-peer messaging built-ins (fx-mesh-state-and-agents.md
   Part 2), #1477's outputs as topics, OSC input as a publisher.
