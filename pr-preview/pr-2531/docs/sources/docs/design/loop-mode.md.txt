# Loop mode

Status: loop mode and kiosk v2 (desk D-712 to D-720). PR 0 was the protocol, PR 1 the
firmware engine, PR 2 mesh loops (the effect-store share and the relayed loop arms).

A loop is a named playlist of stored effects that the lamp cues and crossfades through by
itself, for example "red for 10 min, then the aurora for 10 min with a 5 s crossfade". It
runs with no app connected, survives a reboot, and on a mesh every member cues on the same
frame.

A player with the engine says `"loop"` in its features (welcome); the app shows its loop
screens only to such players. The desktop host player does not run loops and does not say it.

## The loop

A `Loop` (ledmapper.proto) has:

- `id` (1..255), a `name` (≤ 24 bytes);
- 1..16 `entries`, each:
  - a stored `effect_id`;
  - a `duration_s` (10 s .. 24 h);
  - an optional `crossfade_ms`, its incoming fade (0 = the loop's);
  - an optional `keypoint` (a saved look, recalled onto the deck);
  - optional inline `uniforms`;
  - an optional `brightness`;
- the loop's default `crossfade_ms` (3 s), its glide `curve` and `color_mode`;
- `shuffle` + `seed`: a fresh order each cycle, the same on every lamp.

A fade is at most half its entry. A lamp holds 4 loops. The pure logic is
`//firmware/schedule` `loops.rs` (no_std, shared with `player_rs`): the wire form, the
position, the shuffle and the planner.

## Position is a function of time

A run has an **anchor**, an instant on UTC. Where the run is (cycle, entry, time left) is a
pure function of `now - anchor` (`loops::position`). Nothing counts boundaries, so:

- **A reboot lands back in sync.** The run record holds the loop and the anchor. At boot the
  run resumes at the entry the time says, with a short catch-up fade. If that effect already
  shows, there is no fade at all.
- **A late mesh member** (PR 2) lands on the same entry as the others.
- **A shuffled cycle** is a pure function of `(seed, cycle)`. Each cycle is a Fisher-Yates
  permutation. A cycle never starts on the entry the previous one ended on (n ≥ 3).

Who sets the anchor:

- `loop_control{play}`: an explicit `anchor_unix_ms`, else now.
- A schedule `loop` action: the rule's fire instant. A boot reconcile re-hands out the same
  instant, so the run is not restarted.
- `loop_control{skip}`: shifts the anchor so the next entry starts now.

With no valid clock (a power cut on a site without internet), the run starts on uptime, from
its first entry. Once a clock comes, the run moves onto UTC without a visible change: the
entry showing stays until the UTC time line's next boundary, and a boundary already queued on
uptime is taken out. A run started with no clock
gets its UTC anchor then, written once.

## A boundary

The loop task plans at 4 Hz (`lm_loop_tick`). When a boundary is 2 s away:

1. **Read ahead, off render.** `poll_loop` (main.cpp) releases the mutex and, below render's
   priority, reads three things:
   - the loop file;
   - the entry's stored-effect record (`fxs.<n>`);
   - the keypoint's files.
2. **Load onto the hidden deck.** The effect loads onto the deck the crossfade is away from,
   active. It renders at weight 0, so it is warm by the boundary. Its keypoint recall
   (`blend_keypoints{weights:[{name,1}]}`) and its inline uniforms (`set_uniforms{commit:
   false}`) apply to that deck. Nothing is persisted.
3. **Glide on the boundary frame.** An internal `K_LOOP` frame (sched_ffi.rs) is queued for
   the boundary's device ms.
   - **On a mesh:** through `mesh_due_ms`, onto the show grid's frame, so every member uses
     the same one.
   - **On the frame:** render starts the crossfade glide (the loop's curve and colour mode)
     and ramps the entry's brightness alongside.
   - It also arms the crossfade hold (`XF_GLIDE_DUE`), so the two-deck frame cost is paced
     one frame ahead.
4. **Follow the clock until then.** The device time is worked out once, so every loop pass
   checks it against the clock (`follow_clock`): network time after a restart, a time set by
   hand or the mesh's can correct it in those 2 s.
   - **By more than a frame and a half:** the queued frame moves to the boundary's new device
     time, either way, or to the next frame if that has passed. Smaller corrections move
     nothing. The mesh's correction is the same for every member, so all of them move or none.
   - **Mesh time that comes after the staging:** the frame moves onto the show grid, however
     little that is.
   - **Out of reach** (the entry is over already, or its boundary is more than 4 s away
     again): the queued frame is taken out, and the run plans anew.
   - **After the boundary:** a clock that goes back a little doesn't glide a second time. One
     that goes back more than 4 s returns the run to the entry in force.

Effects keep running throughout: nothing blanks and render never waits on flash. A missing
effect skips its entry: the previous one keeps showing, and `loop_state.missing` names it. A
power transition that owns deck B holds the step, and a late boundary becomes a catch-up.

The serial log:

- `[loop] stage id= idx= in_ms= deck=`
- `[loop] boundary id= idx= late_ms= unix_ms=` (the frame it started on)
- `[loop] xf_done id= idx= ms=`
- `[loop] play` / `pause` / `resume` / `skip` / `stop` / `anchor`

## Flash

Nothing is written per entry. The writes are:

- one file per loop, `/lfs/loop.<slot>` (≤ 4 KiB), on an edit. Set_loop pages assemble in
  `/lfs/loop.tmp` (8 entries per page, in order);
- the run record, `/lfs/loop_run.pb` (16 B), on a start, a stop, a skip, or once when a
  clock first comes to an uptime run.

Every write goes through the temp + fsync + rename path, below render.

**Budget.** The littlefs partition is 384 KiB, and 128 KiB of it stays free for maps
(`kFsUploadReserve`, guarded at every store write).

- Loops: 4 × 4 KiB = 16 KiB at most.
- The effect store grows to 16 records (D-714): ≤ 16 × 4.4 KiB = 70 KiB at most, which
  still leaves the map reserve intact.
- A full store of long ids and names can outgrow the 2 KiB reply buffer. When it does, the
  `stored_effect_list` reply leaves out the uniform-name summaries.

## Pauses

| Cause | `LoopNow.paused` | Ends |
|---|---|---|
| A manual change of what shows: `set_effect`, `submit_effect{activate}`, `load_stored_effect{activate}`, `set_crossfade` (never a replay, never the loop's own staging) | `MANUAL` | 15 min after the last one, faded back to the entry in force (D-713) |
| The same from a kiosk visitor (a locked connection) | `VISITOR` | The kiosk's idle revert: with a run, it returns to the loop, not the attract show |
| A live show (the schedule's D-567 hold: seq'd controls in the last 30 s, or a `hold_s` lease) | `LIVE` | Boundaries pass, counted as `LIVE` skips; the next one after it steps normally |
| `loop_control{pause}` | `HELD` | `loop_control{resume}` |

A resume, a skip or an edit of the running loop fades to the entry in force. `loop_control`
can give it a frame (`apply_at_ms`) and a fade (`crossfade_ms`).

## With the schedule

A `ScheduleRule` with a `loop` action starts or stops a run. "Play loop L from X to Y" is
two rules sharing a `block`. A loop start or stop is a state rule of the same kind as an
effect rule, so the latest one wins at the boot reconcile. A start with `power` also
competes with the power rules. The engine hands each rule out with the parts it won
(`Fire::parts`).

- A start with `power` turns the lamp on through its power transition. A stop with `power`
  turns it off.
- A stop with `then_effect_id` crossfades to that stored effect, like an effect rule.
- An effect rule ends a run.

## The arms

- `set_loop` (150): `replace_all`, `loop`, `more` and `entry_offset` page a loop in.
- `delete_loop` (151): by id, or all.
- `get_loops` (152): a page of entries.
- `loop_control` (153): play, stop, skip, pause, resume.

The reply is `loop_state` (75): the list, a page of one loop's entries, the run (`LoopNow`),
the counters and the result. It is pushed, at most once a second, on an entry, a start, a
stop, a pause or a resume, to the connections that asked about loops. `kiosk_status.loop`
carries the run too. Behind the kiosk lock, `get_loops` is a read; the other three are
refused.

## On a mesh

Every member runs its own copy of the group's loop; nothing coordinates a boundary. They
stay on the same frame because they agree on the anchor and on time:

- **The effects** go into every member's store with one effect share each:
  `mesh_send{inner: submit_effect{store}}` (gateway feature `mesh_store`). Members fetch the
  blob as for any share (mesh M6) and store it on their loop task; nothing changes on a deck.
  The gateway stores its own copy when it starts the share, so the app's direct reply is its
  own (`result_ready`, or the store's error). A member whose store refuses it answers FAILED
  with 0xb030 (`store_full`), 0xb031 (`store_no_space`) or 0xb032 (`no_store`) in the
  `mesh.result`. A store share is never cued or timed.
- **The loop and its control** go through the relay allow-list (`gateway.rs RELAYED`):
  `set_loop`, `delete_loop`, `loop_control` and `load_stored_effect`, never `get_loops`.
  - A mesh packet holds about 170 bytes of inner message, so the app pages a loop one entry
    at a time (`entry_offset`, `more`). The app's whole-mesh route sends a page too big for a
    packet to the connected fixture alone; only an effect program is ever shared as a large
    payload.
  - `loop_control{play}` carries an explicit `anchor_unix_ms` (the app's now + 1 s), which
    every member uses rather than its arrival time. A resume or a skip can carry
    `apply_at_ms`, which the gateway stamps on the show clock like a `set_crossfade`.
- **One instant everywhere.** Each member maps a boundary from its wall clock (the mesh's
  `CLOCK` record on mesh time) through `mesh_due_ms` onto the show epoch's grid, so every
  member's `K_LOOP` frame is the same grid frame (`[mt] apply k=` on the dev mesh image). A
  member rebooted mid-run resumes from its record: on uptime until the mesh clock reaches it
  again, then on the shared time line from the next boundary.
- **A member back on the mesh** gets the group's look as an M6 catch-up. While its own run
  is resumed, that catch-up leaves out the frames that would change what shows
  (`lm_loop_owns`): the run is the group's, already in force, and the group's look applied
  over it would replace the entry and pause the run as a manual change on that member only.
- **The rung across a stage.** Staging an entry on the hidden deck keeps the frame-rate
  autoscaler's rung. A fresh search starts at 30 fps, which is off the 12.5 ms grid, so the
  boundary would apply on plain time and members could land a frame apart.

## Tests

- `//firmware/schedule:loops_test`: the wire form, the bounds, the position, the shuffle and
  the planner. Also loop rules across outages, an overnight window, the power / show split
  and DST.
- `//firmware/player_app:loop_test`: the C ABI flow through main.cpp's part. It covers:
  - set, page and list;
  - a boundary staged 2 s ahead and glided on its frame;
  - the clock corrected before, while and after a boundary is planned, both ways, several
    times and on a mesh: the boundary comes once, at its corrected time;
  - the manual pause and its resume, and a live hold;
  - a reboot back in sync;
  - flash writes only on a start or a stop.
- `//firmware/mesh/meshsim:meshsim_test` `loop_on_mesh_time`: 6 fixtures at ±20 ppm plan
  the group's loop from one anchor on their mesh wall clocks; every boundary lands on one
  grid frame on all of them; a member rebooted mid-run rejoins on the entry in force and the
  next boundary is on the shared frame; a member missing one entry's effect is on the shared
  frame for the next. Then `set_loop` and `loop_control` fanned out through the allow-list.
- HITL `//pi/hitl/harness:mesh_loop_sync` (two DUTs, dev mesh image, a closed mesh with the
  run's admin key and a grant on the gateway connection, as `mesh_effect`: a dev mesh's
  envelope trust carries no M6 scene; pure verdict in `mesh_loop_sync_core.py`): the effects
  shared into both stores, the loop paged and played
  through the gateway, every boundary on the same grid frame on both DUTs over four cycles,
  and the member reset mid-run back on the shared frame.
- HITL `//pi/hitl/harness:loop_fire_netstack`, with its pure verdict in `loop_core.py`:
  - the boundaries start on time and on their frame, with each entry's crossfade;
  - a soft reset resumes the run on the entry the time says, and a boundary planned before
    the clock was put right moves with it;
  - render has no late frame throughout.
