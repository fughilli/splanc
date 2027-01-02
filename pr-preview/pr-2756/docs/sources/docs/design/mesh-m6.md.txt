# Mesh M6: effect sharing, scenes and catch-up

> Background for developers. To use this feature, start with [Mesh networking](https://fughilli.github.io/splanc/docs/network/mesh.html).

M6 of [mesh.md](mesh.md) §15: the blob kind on the page protocol (§5.5), effect
distribution, scenes and catch-up for late joiners (§5.6), and the `mesh_effect` HITL.
Stacked on [M7](mesh-m7.md) (#594). Before M6 only a message that fits one mesh packet
(~160 B) was relayed, so an effect with any uniform (its manifest alone is ~250 B) reached
only the connected fixture. Now an effect of any size up to the player's effect limit
(4 KiB of `.fxb` on a C6) reaches every member, and they all switch to it on the same frame.
Maps stay per fixture.

Measured with `//pi/hitl/harness:mesh_effect` on hitl-rig-1: three C6 players (c6-123170 =
a, the gateway; c6-711130 = b; c6-711f48 = c) on the rig AP, `:esp32c6_netstack_meshdev`,
membership and grants as in M7 (`mesh_admin_tool` stands in for the app). The client holds
one wss connection to a only. Logs and JSON: `/workspace/.claude/mesh/m6/runs/`.

## Results

Runs r4, r5 and r6 (2026-11-22), all passing every M6 gate; r6 is the final code (scene
dispatches moved onto the relayed-control path for the loopTask stack bound): 8/8 rounds,
spread 0.23–1.33 ms, submit to all 0.59–1.31 s, late joiner 5.7 s, reboot 1.5 s with no
reload, member heap min 42 896 B. r5 and r6 first reported late frames the gate could not
attribute: on r5 a's membership write at its first join (logged after its `[late]` line),
on r6 the gateway's sharded-upload windows to `/lfs/upload.tmp` (only the first window is
logged). Both are flash writes; the gate now attributes them, and r4–r6 re-judged from
their logs have no late frame outside effect loads and flash writes. Numbers below from r4. Effects: `meshStorm` (1 981 B fxb, 7 uniforms,
a 1 998 B submit_effect frame) and `meshEmber` (2 907 B fxb, 11 uniforms, 2 924 B frame),
alternating; odd rounds go as 1 KB `upload_chunk` windows (the BLE path's sharding).

| | Result (r4) |
| --- | --- |
| **Every member runs it**: 8 rounds of `mesh_send{submit_effect}` to a | **8/8**: a answers `result_ready`, b and c answer OK, all three run the new effect (`get_effect_uniforms`) |
| **Same frame**: the load's instant on the AP clock (the rig AP's beacons, as M4/M5) | spread **0.4–1.9 ms** (one frame is 12.5 ms); the same time-base grid frame `k` on all three in 8/8 |
| Submit → every fixture switched | **0.58–0.86 s** (one wss frame), **0.83–1.26 s** (1 KB windows) |
| Members' fetch (2 KB / 3 KB, from the gateway) | 269–362 ms / 479–548 ms (13 / 19 chunks at the 20 ms bulk pace) |
| Pushed `MeshResult` | 0.35–1.10 s after the submit |
| The load itself (render task, at its frame, on the tick stack) | 2.8–3.4 ms |
| **Render during transfers**: members | **no late frame on b or c in any round**; 80 fps (the autoscaler restarts after each load, as for any load: 30 → 80 over ~6 s) |
| Render on the gateway | late frames only next to its flash writes: the sharded upload's `/lfs/upload.tmp` windows (an existing path: any sharded upload does it) and the persisted effect (20–160 ms littlefs writes) — desk item |
| **Heap**: lowest free on a member while a blob is in flight | **42 992 B** (2.9 KB blob held), 45 932 B for 2 KB; the gateway 38 020–39 108 B at the share |
| **Late joiner**: c's mesh off, a new effect and a committed uniform (cloud_speed 1.25) shared, c's mesh on | c rejoined, synced and was **caught up 5.7 s** after `MESH ON`: runs the new effect, cloud_speed 1.25 = a's |
| **Reboot**: b reset | caught up **1.4 s** after its bridge came back: its persisted effect was the blob (found by hash, `skipped=1`: **not reloaded**), the state blob (54 ms) applied |
| Resets | none outside the reboot |

r1 found the render task's stack too small for a load (the load now runs on the tick stack);
r2/r3 found harness issues (a second wss to the gateway ended the app's session; the
reboot's catch-up landed in the reset capture; the grid index `k` differs when fps differ,
so alignment is judged on the AP clock). meshsim `effect_share_and_late_joiner`: 3.5 KB to
three members applied at one instant 460 ms after the share, 4.4 KB at 10 % loss in 930 ms,
a late joiner caught up 620 ms after joining, a rebooted member without a reload.


## How the app uses it

Nothing changes for the app's code paths: with whole-mesh control on (`client.meshAll`),
`client.submitEffect(id, fxb, activate, deck)` shares the effect with the whole mesh
instead of loading it on the connected fixture alone. The explicit call is
`client.meshShareEffect(effectId, fxb, {deck, activate, nodes, group, leadMs, wantReply,
timeoutMs, skipGateway})` (web/src/net/meshEffect.ts):

- the direct reply is the connected fixture's `result_ready{effectId}` (or the error a load
  would give: `bad_fxb`, `effect_too_large`), as before;
- with `wantReply` (the default) the per-member outcome is pushed as `mesh.result` (op id)
  to `client.onMeshResult` subscribers;
- `meshLargeShare(client, msg)` is the hook for the app-UI's `setMeshLargeSender` (#613): it
  shares an effect the app already loaded on the connected fixture with the other members
  (`skipGateway`; they switch together, the connected one switched on arrival).

On the wire it is the M5 arm: `mesh_send{inner: submit_effect}`, now of any size. Bigger
than one transport window (BLE, or over 4 KiB on wss) the whole `mesh_send` goes as
`upload_chunk` windows of kind EFFECT, which the firmware reassembles and hands to the mesh
gateway (after the kiosk gate) instead of the player core.

## Design

### Blobs (firmware/mesh/src/blob.rs)

A blob is an encoded `ClientMessage` (a `submit_effect` frame, or a state blob of small
frames), named by its SHA-256 (8-byte id on the wire). It travels on `BULK` (non-admin,
lowest relay priority, inside the mesh envelope), one hop at a time, pulled like the swarm's
page protocol with one page per blob:

- a node that wants blob H sends `REQ{id, size, 64-bit missing bitmap}` to a holder (one
  that announced it with `HAVE`, or the scene's origin) when nothing came for 120 ms;
- a holder answers with the missing 160-byte chunks, one `DATA` per paced bulk slot
  (`send_bulk`'s 20 ms gap and credit gate, §10.6); to a neighbour that is a one-hop
  broadcast, so every node fetching the same blob takes it too;
- complete, the receiver checks the SHA-256 against the scene's hash and only then keeps it,
  announces `HAVE` and serves it in turn. A mismatch is dropped and counted (`bad_hash`); a
  fetch without progress for 15 s is given up (`stalled`).

Largest blob: 64 chunks × 160 B = 10 KiB.

### Scenes (SCENE port, admin-class)

`SceneMsg{op, flags, apply_at, targets, ≤ 2 × (sha256, size)}` goes through the admin
session (`send_admin`: per-receiver MACs, M7), so members take blob names only from the
session, never from gossip, and a blob is authorised by the admin's unlocked connection and
content-addressed. Flags: `APPLY` (at `apply_at` on the show clock), `NOW` (as soon as
held), `WANT_REPLY`, `CATCH_UP` (an effect equal to what the member shows is not reloaded).

### Sharing an effect (`MeshStack::distribute`)

1. The gateway checks the frame as a load would (`lm_fx_check_effect`: parses, fits, not a
   driver, not a store write), answers the app, keeps a copy (heap, only while in use) and
   sends `Scene{hold, want_reply}`. No show clock yet: the session starts one (desk #79).
2. Members fetch it and answer "have"; the gateway collects the answers (`Fanout`, 12 s).
3. Then (`Event::Fetched`) the gateway picks `apply_at = now + lead_ms` (default 250 ms) on
   the show clock, sends `Scene{apply, apply_at}` and stages its own copy for that time.
4. Each member hands the frame to the render task (`lm_fx_stage`), which loads it at the
   first grid frame at/after `apply_at` (inside `lm_sched_apply`, like a scheduled
   `set_effect`): everyone switches on the same frame. A member that got the blob after the
   time loads it at once (late) and says so. The loaded deck-A effect is persisted on
   loopTask like a deck-A upload (it resumes at boot).

Both messages are single broadcasts that no radio confirms, so the gateway sends each again
to the members that have not answered (`share_again`, #2332): the first after 2, 4.5 and 8 s,
the second after 80 and 160 ms, before the switch, and after 600 ms. A copy is one packet per
16 members, one a tick, and a member that has the message already ignores it. A cue
(`mesh_cue`) and a shared driver module are still sent once (#2379). When the second message
is due, the receipts for a large mesh's "have" answers can fill the send queue: the message
then goes out the same way from the next ticks on (#2386).

### Catch-up (members that join or reboot later)

The gateway counts scene changes made through its session (shares, relayed control). A
member that syncs with the session after one (its Ack: it joined, or rebooted) gets a
catch-up scene: the gateway's persisted effect frame (`/lfs/fx.pb`) and a state blob of its
current look (deck A's uniform values, brightness, crossfade: `lm_fx_scene_frames`), applied
at once. A member whose persisted effect is that blob (the rebooted one) finds it there by
hash: no fetch and no reload; the state frames still apply. A member that answered a share's
second phase with anything but OK gets a catch-up too.

**Ordering: a newer local load stays.** A catch-up carries when the gateway's look last
changed (its `apply_at`, unused with `NOW`: mesh seconds + 1 on synced mesh time, 0 unknown).
Each member keeps a record of its deck-A effect (`/lfs/mesh_look.bin` on the chip that runs
the mesh; on a P4 + C6 board, the C6): its hash, whether it came from the mesh or was loaded
on this fixture (an app's direct `submit_effect` / `load_stored_effect`), and when it first
saw it. A catch-up leaves the member's look alone (effect, deck B and state) when its effect
was loaded locally at or after that change; a member that missed a newer mesh-wide change
still takes it. The record survives a reboot (a re-read of the same fx.pb keeps it), so a
rebooted member no longer reverts to the gateway's look over its own newer one. Unknown
times (an older gateway, mesh time not synced at either end) keep the old rule: it applies.

**The group's look and a lamp's own.** A change counts as the group's only when it went to
the whole mesh (`Targets::All`). An effect sent through the mesh to some lamps is their own, as
if loaded on them directly: they record it as loaded here, the gateway does not count it as a
scene change, and a lamp that fails to load it gets no catch-up. Each lamp keeps the last
group change it knows (`GroupLook`: 8 bytes of id, when it changed) apart from what it shows,
behind the 40 bytes of `mesh_look.bin` (52 now; older firmware reads the first 40, and a
40-byte file loads as "no group change known"). The id covers the effect id and its program
only: the app may load an effect on the gateway itself and share it with the others
(`skip_gateway`) in a frame that differs. A gateway that shows its own effect sends no
catch-up of it. Its catch-ups say that they carry the group's look (`SceneMsg::GROUP`, 32;
ignored by older members); one without the flag (older gateways, which may send their own
effect) applies as before but teaches a member nothing about the group. For the record this
is one flash write per change, as before, except on a gateway that the app loaded itself
(`skip_gateway`): one more.

### A lamp that missed a change (`splanc_mesh::look`)

A lamp out of reach for a change, with its session intact, neither reboots nor rejoins, so the
catch-up above never comes. Each lamp therefore announces the group's last change it knows
(id, mesh second; and since when it shows an effect of its own) behind its capabilities: on
a change, and once a minute. 16 bytes; older gateways ignore them. The gateway compares when
it arrives and keeps nothing per lamp:

| The other lamp | The gateway |
|---|---|
| knows an older change (or one whose time is unknown) | sends it a catch-up |
| shows its own effect, chosen after the group's last change | leaves it; the group's next change is for it too |
| knows a newer change than the gateway | sends nothing; `MeshState.newer_look` tells the app |
| announces nothing (older firmware), or the gateway's own time is unknown | does nothing |

- **One time for a change.** The first phase of a share carries the gateway's mesh second
  (`apply_at`, unused without `APPLY` until now), and every lamp stores that. A cue or a
  relayed control is stamped by each lamp when it arrives; changes at most 2 s apart
  can't be ordered, and the gateway's wins.
- **Nor the other way round.** A lamp doesn't take a catch-up of a change older than the one it
  knows (its gateway missed that), nor one stamped later than now: that gateway is on another
  mesh time still, as two parts of a mesh are for some seconds after they meet. Once they share
  one time, the stored times move along and the announcements settle it.
- **Repeats.** Not within 10 s of a change; then at once, and again after 1, 2 and every
  10 minutes for as long as the lamp says it is behind. The next change starts afresh.
- **The power went on every lamp.** Mesh time starts near 0 again, and the stored times are
  from before. At the first sync after a boot, a stored time later than mesh time becomes
  unknown, so any change from then on is newer. An effect picked before that sync gets its
  time at the sync. Left open: a lamp that was away during the cut, and comes back once mesh
  time has passed its old time, looks newer; the app is told, nothing is overwritten.
- **Scenes** are compared by the scene cued and when, never by the entry a lamp shows.
- **A member's word is not an admin's.** A lamp that is behind takes the change only from a
  gateway with an admin's session. With the phone on the lamp that is behind, nothing
  would happen. So once the same `newer_look` has lasted 70 s, the app opens a second
  connection to the lamp it names, unlocks the mesh there and waits up to 150 s: that lamp
  sends the catch-up at the next announcement, and no other lamp reloads anything
  (web/src/store/meshNewerLook.ts). The 70 s are for a phone that is on that lamp already: it
  would have settled this. A second try follows after 10 min, then none until the next change or
  connection. `own` lamps are never asked. What can't be corrected is one entry in the lamp's
  Events.

### Firmware (firmware/player_app/mesh_blob.rs)

- **Store**: three slots (receiving, complete, staged), heap buffers only while a blob is in
  use, freed after 20 s idle; `/lfs/fx.pb` is found by hash. Zeroed before free.
- **Where the work runs**: fetching, serving and hashing in the mesh tick (below the render
  task, PR-40); applying scenes (staging, dispatching state frames, the catch-up's reads) in
  `ns_mesh_scenes` on loopTask's stack after the tick; the effect load itself on the render
  task at its frame (the only way to switch on one frame).
- **Into every store** (`mesh_store`, loop mode: docs/design/loop-mode.md "On a mesh"): a
  share whose `submit_effect` has `store` is dispatched on loopTask like a state frame, which
  writes the member's effect store; it is never staged, cued or timed, and the gateway stores
  its own copy when it starts the share. A refusing store answers 0xb030..0xb032.

### Cue, then switch at a given time (`mesh_cue`, synced-show.md "Deploys")

A share today switches at `now + lead_ms` on the gateway, after the fetch. To land
a mesh on the same frame as other meshes and standalone lamps, the caller picks the
instant. The gateway advertises `mesh_cue`, and `MeshSend` has two fields:

- `hold = 7`: **cue only.** The blob is distributed and every member fetches and
  verifies it. The scene is sent without APPLY, so nothing loads. The gateway pins
  the blob and remembers it (hash and targets) for 30 s (`HELD_US`).
- `apply_at_ms = 8`: **switch at this show-clock time** (the caller's time base,
  which the members map through the mesh epoch). For the held hash and targets the
  gateway skips the fetch and sends one APPLY scene with that instant
  (`mesh_blob::plan` → `ApplyHeld`). Without a cue it distributes, with the fetch
  clipped to end 150 ms before the instant (`fetch_until`), then applies at it.

Members need nothing new: a WANT_REPLY scene without APPLY already fetched only,
and an APPLY scene already staged the frame for its `apply_at`. So **only the
gateway needs the new firmware**. A member that loads after the instant answers OK
with code `0xb011` (`LATE`), so the caller can tell a late start from an on-time
one. A cue or a timed switch with no other member in the session is refused
(`NO_MEMBERS`) instead of loading on the gateway alone, so the caller can fall
back to the lamp's direct path.

The staged load is a `submit_effect` with its `deck` and `activate`, so a share can
also cue deck B (parked, or running unseen for a crossfade). The bridge uses deck A
at the frame when deck A shows or nothing runs, and the idle deck plus a relayed
crossfade cut when deck B shows (a late member would otherwise flash the old deck-A
effect), or when the gateway predates `mesh_cue`.

Tests: `mesh_blob` (`a_cue_then_its_switch_skips_the_fetch`,
`a_timed_share_stops_fetching_before_its_time`), the lone-gateway refusal in
`mesh_ffi`, and meshsim `cue_then_switch_at_a_given_time`. There, two of three
members are cued, all switch at +150 ms, and the cued members and the gateway land
on the instant. The uncued member is 229 ms late and is the only one with `0xb011`.

**Start values and glides** (D-687, D-685; members need these, unlike the cue).
`set_uniforms{effect_id}` (`fx_values_for`) holds values for one effect only: a
deck holding another effect drops them. A scheduled change that is due on the frame a
staged load lands is applied right after that load (`lm_sched_apply` holds back what
is due at or after the load's time, and `lm_fx_staged_apply` applies it after the
load). So start values relayed with the switch's `apply_at_ms` land on the new
effect on the switch's frame. `set_crossfade{duration_ms, curve}` (`xf_ramp`) is a
glide every fixture advances per frame from its own position when it applies. The
bridge relays both only when every targeted member reports the gateway's build.
Tests: `//firmware/player_app:xf_ramp_test`; HITL `mesh_effect` (the `cue` phase's
start values on every DUT, and the `deck_b` phase's glides read back on every DUT
while they run). Cost: bin 2 228 272 → 2 229 408 B (**+1 136 B**); `stack_bound_test`
unchanged (render bound 3 392 B, loopTask 9 280 B).

**Cost** (default image, PR #772 head as base): bin 2 223 056 → 2 228 288 B
(**+5 232 B**: `.flash.text` +4 872, `.flash.rodata` +360; IRAM, `.dram0.data` and
`.bss` unchanged). `layout_test` headroom 70 704 → 65 472 B beyond its reserve.
`stack_bound_test` is unchanged (loopTask bound 9 280 B).

## Cost

- **Flash** (default image, both built here from the same base): M7 tip (fc7177a01) 2 275 104 B →
  **M6 2 283 056 B (+7 952 B)**; `//firmware/loader:layout_test` passes with **10 704 B**
  of its headroom left. M6's own code is ~+19 KB (the crate's blob/scene/share 7 KB, the
  firmware store and scene glue 7 KB, the player's staged load, check and scene frames
  2.5 KB, the gateway arm 1.5 KB); the swarm's firmware image updater and settings
  bundles were made host-only here (−12.5 KB), then kept on the C6 by desk D-463 (OTA over
  the mesh comes back on them): +12.5 KB again.
- **RAM, default image**: `.dram0.data` identical, `.dram0.bss` **+56 B** (the staged
  load's slot in the player, the tick-stack trampoline). Mesh off: nothing else.
- **Heap while on**: the mesh block grows by the blob slots' bookkeeping (~200 B); blob
  bytes are heap only while a blob is in use (≤ 3 slots, freed 20 s after last use).
- **Stack**: fetching, serving and hashing on the tick stack (painted high water as M7);
  the staged load on the tick stack from the render task (render keeps its 5 KB); a
  scene's dispatches go through the transport like relayed control (`ns_mesh_take_dispatch`),
  so `//firmware/player_app:stack_bound_test` holds: loopTask bound 9 280 B (11 920 B with
  margin of 12 288 B).


## Open

- **Catch-up needs the session.** As for the show epoch (M7), a member that rejoins while no
  app holds a grant renders what it persisted until the next unlock (desk item).
- **Deck B** is part of a catch-up (desk D-465): every fixture keeps its loaded deck-B frame
  in RAM (never persisted; up to the effect cap of heap while one is loaded), and the
  catch-up scene carries it as a third blob, with deck B's uniforms in the state blob.
- **Multi-hop**: every holder serves its neighbours (Deluge), but a member keeps a blob only
  20 s after it applied it; a far member that starts fetching later than that asks the
  gateway (unicast over the mesh).
- **The effect load costs a frame** on every fixture, as any direct upload does (24 KB arena
  reset, JIT build); `[mesh] fx applied load_us=` reports it.

## Follow-up: effect uploads reassembled in RAM (desk D-464)

The sharded upload path appended every window of a kind-EFFECT upload to `/lfs/upload.tmp`
(r4: 20 late frames on the gateway, all next to those writes). The netstack player now
reassembles EFFECT windows in one 4.5 KiB heap block (held only while they arrive) and
dispatches the frame from it. Runs r7 and r8 (2026-11-22, hitl-rig-1, `--ble`):

| | r7 / r8 |
| --- | --- |
| Gateway late frames next to flash writes, whole run | **2 / 3** (r4: 20): only its membership write at the first join and the shared effect's persisted copy after a switch; none during an upload (6 RAM uploads each run) |
| **BLE end to end** (the rig's adapter as the phone on BLE, the wss client still connected): unlock over BLE, a 2.9 KB effect as 1 KB windows | `welcome`, unlock OK, `chunk_ack` ×2, **`result_ready`**, the `mesh.result`; **all three run it**, the same grid frame, spread 0.27 / 1.06 ms |
| Gateway heap during the BLE + wss session | lowest free **35 588 B** (r8; r7 37 384 B) with the RAM upload block in use; the since-boot minimum stays **20 832 B** (set at `MESH ON`, as before) |
| Share rounds (8, as before) | 8/8 every member OK and running, spread 0.25–1.15 ms, submit to all 0.58–1.05 s |
| Late joiner / reboot | caught up 5.7 s / 1.5 s (no reload) |

Members show 20–24 late frames (16–25 ms intervals) whenever the harness opens a wss
connection to them to check what they run: the TLS server handshake's ECDHE shares the CPU
with an effect running near its frame budget. That is the app connecting to a fixture, not
the mesh; the gate reports it (`tls`) and does not count it (desk item).

Flash: the default image is 2 284 240 B (+1 184 B over #614), layout_test headroom 9 520 B;
loopTask stack bound 9 360 B (12 020 B with margin, of 12 288 B).
