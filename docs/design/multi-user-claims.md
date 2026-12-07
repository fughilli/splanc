# Multi-user control: one mesh model, many gateways, claims and cues

Status: design (this document). Nothing here is built yet.

## Owner's request

> "Up next, we're going to completely revamp how multi-user works. The goal is to:
> - Canonicalize mesh mode
> - Enable multiple gateways to the mesh (including the bridge)
> - Enable multiple clients (phones, iPads, custom integrations) to "claim" devices. A claim
>   has expiry, and an admin can also force-drop claims and/or exclude all claims (regaining
>   control over the mesh).
> - Claims can be soft, allowing other clients to claim (dropping the current claim).
> - App UI should allow cueing claims (e.g. I want to cue Deck B on fixtures A, B, and C so
>   that only those go when I crossfade)
> - App UI should surface current claims (who is controlling what) as well as what is cued
>   (which decks are loaded and what are the crossfader positions)
>
> The single-fixture UI flows should be equivalent to the mesh flows for a single-fixture
> mesh. We should refactor to make this true at the architectural level--fixtures are always
> in a 1-fixture closed mesh by default."

## Contents

1. [Summary](#1-summary)
2. [What exists today](#2-what-exists-today)
3. [Model: the mesh is the only topology](#3-model-the-mesh-is-the-only-topology)
4. [Identities and rights](#4-identities-and-rights)
5. [Gateways](#5-gateways)
6. [Claims](#6-claims)
7. [Cues, decks and the crossfader](#7-cues-decks-and-the-crossfader)
8. [Protocol](#8-protocol)
9. [App UI](#9-app-ui)
10. [Agent and MCP](#10-agent-and-mcp)
11. [Testing](#11-testing)
12. [Phased plan](#12-phased-plan)
13. [Open PRs: fold, keep, supersede](#13-open-prs-fold-keep-supersede)
14. [Decisions for the owner](#14-decisions-for-the-owner)

## 1. Summary

- **Every fixture is always in a mesh.** A fixture with no mesh state makes itself a
  1-member closed **solo mesh** at boot. A solo mesh is the logical part only: mesh id,
  membership, admin key and the claim table. The radio part (`MeshStack`, ~17.7 KB of heap
  on a C6) starts only when a second member is added. So a solo fixture costs well under
  1 KB more than today.
- **One control path.** The app and the agent send control as `mesh_send` to a gateway.
  For a solo mesh, the gateway is the fixture and the targets are just itself. The
  "direct vs whole mesh" switch, the `NO_MEMBERS` fallback and the bridge's per-fixture
  sessions all go away.
- **Many gateways at once.** Any fixture (C6: one wss slot and one BLE slot; P4: two wss
  slots and BLE), the bridge, and the host player (#720) can be gateways, all at the same
  time. The bridge and the host player can serve any number of clients. Clients pick a free
  gateway from the status every member already broadcasts. If a gateway dies, the client
  moves to another one, and its claims carry over.
- **Each fixture is the source of truth for its own claim.** A claim is "who may drive this
  fixture". The fixture already has to enforce it, so it also decides it: acquire requests
  are serialised in the order they reach the fixture. No leader, no consensus and no
  replicated table are needed. Gateways only cache what fixtures report. Only mesh-wide
  admin state (the lockout) is ordered, by generation, as `SetMode` is in #721.
- **Claims** have a holder (a principal key, plus a sub-client for clients behind the
  bridge), a kind (soft or hard), a lease the holder renews, and an audit trail.
  - A **soft** claim gives way to another claimant.
  - A **hard** claim gives way only to an admin's force-drop.
  - **Exclude all** (lockout) drops every claim, refuses everyone except the admin and the
    people the admin lists, persists across reboots, and ends when the admin ends it.
  - A claim that ends, for any reason, never changes a pixel. The effect keeps running on
    its current values.
- **Cues.** A cue loads an effect onto the idle deck of a set of fixtures, tagged with a
  cue id. A crossfade addressed to that cue moves only those fixtures. A timed "go" runs the
  fade inside each fixture from one show-clock instant, so all of them move on the same
  frame without a fader stream.
- **Everyone sees everything.** Every fixture adds a small claim-and-deck record to its
  status: holder, kind, time left, cue, the effect on each deck, and the crossfader
  position. The app's new **Stage** screen shows who controls what and what is cued. It
  replaces Show Mode, "Live via bridge" and the per-fixture live screens. A single fixture
  is just a Stage with one tile.
- **The postmortem's slot fight goes away by construction.** The bridge stops holding a
  session to every lamp. It holds one session to one gateway per mesh, or none once it
  relays over its own radio. That frees every other lamp's slot for phones.

## 2. What exists today

| Piece | Where | What matters here |
| --- | --- | --- |
| Session slots | `netstack_transport.cpp:1626` (`LM_WSS_SESSIONS` 1 on a C6), `player_app/BUILD.bazel:1388` (2 on the P4 front end) | BLE is a separate slot (`mesh_gw.rs:1218`), so a C6 can serve one wss client and one BLE client at once |
| Idle takeover | `session_takeover.h` (`kIdleMs` 15 s) | Any binary frame counts as activity, so the agent's `time_sync_ping` heartbeat defeats it (postmortem RC1) |
| Admin sessions | `firmware/mesh/src/admin.rs` | A gateway holds **one** `GatewaySession` (`stack.rs:304`); a new unlock with another session replaces it. A member keeps `SESSIONS = 2` (admin.rs:70). Grants last at most 12 h |
| Delegates | `admin.rs` `Delegation`, `docs/design/share-links.md` "Revocable access" | The admin key certifies a delegate key (`SMdeleg1`, 138 B). The bridge is a delegate (#705, #709). There are no rights bits: a delegate can do everything except rotate keys |
| Provisioner token | `docs/design/mesh-m7.md` (D-324) | Device-local: lets whoever provisioned a fixture make it leave or re-provision it |
| Relay allow-list | `gateway.rs:50` `RELAYED` | 21, 22, 23, 31, 39, 44, 102 |
| Member status | `gateway.rs:251` `StatusMsg` (27 B), topology tag `0x24` | No per-deck effect, no crossfade, no claim |
| Lone gateway | #708 | A gateway with no other member applies whole-mesh control itself |
| Decks | `firmware/player_app/ffi.rs:149` `N_DECKS = 2` | One crossfade position per fixture (`SetCrossfade` has no deck field). Deck B is RAM-only |
| Bridge live | `agent/src/bridge/live.ts`, `web/src/ui/screens/bridgeLive.ts` | Holds a session to every fixture while an app is attached (`syncHolds`). The **Show Mode lock** (per player, 30 s grace) is the only lock today, and it lives in the bridge alone |
| Agent | `agent/src/hub.ts`, `server.ts` (`crossfade_to` ~2047) | Addresses every player directly (`hub.each`). No mesh route in the hub; `mesh_send` is a separate tool |
| Schedule hold | `SetSchedule.hold_s` / `release_hold` | Rules are skipped while a live show holds the lamp. The bridge renews the hold |
| Kiosk | `kiosk_ffi.rs` | A per-connection gate in front of every handler. Visitors may play; everything else is refused |
| Who is connected | — | Nothing. `netstack_sessions_open()` is a count |

Constraint from the Dec 5 show postmortem: a C6 serves
**one** wss client. Several controllers each holding direct sessions to every lamp will
fight over that slot. Multi-client control must therefore go through gateways, and only one
client per slot.

## 3. Model: the mesh is the only topology

### 3.1 Logical mesh and radio mesh

| Layer | What it holds | Solo fixture | Two or more members |
| --- | --- | --- | --- |
| **Logical mesh** (new `firmware/mesh/src/solo.rs` plus the claim core in the player) | mesh id, mode, membership generation, admin public key, delegations, revocations, claim, cue, lockout, audit ring | always on | always on |
| **Radio mesh** (`MeshStack`) | backhaul, envelope, replay windows, roster, blobs, time | **off** (no heap) | on |

- The gateway arms (`get_mesh`, `mesh_admin`, `mesh_send`) are answered by the logical layer
  when the radio is off. A `mesh_send` to "all" on a solo mesh is dispatched locally, as
  #708's lone gateway does.
- An unlock on a solo fixture verifies the grant once (ECDSA, ~55 ms, off the render path as
  in M7). There is no roster and there are no per-receiver MACs.
- **Adding a second member** brings the radio up on the admin's command, exactly as "Create
  a mesh" does today, including the `MESH_ADMIN_NO_MEMORY` refusal. **Removing the last
  other member** takes it back down after 60 s.
- Where the radio must stay up for another reason (open mode #721, a host member over the
  IP leg #720), it stays up.

### 3.2 Solo mesh by default

- **New fixtures.** At first boot with no `/lfs/mesh.bin`, the firmware creates a solo mesh:
  a random mesh id, mode closed, **no admin key**. This is the "unowned" state. The
  firmware creates it, so "every fixture is in a mesh" is an invariant of the device and
  does not depend on an app remembering to do it.
- **Taking ownership.** The app's "Make this phone the owner" sends `mesh_admin.provision`
  with the same mesh id and a fresh admin key, and keeps the provisioner token (D-324).
  This is the same call "Create a mesh" makes today, so no new firmware path is needed.
- **Unowned rules.** With no admin key, any client on the LAN may claim and control, which
  is how fixtures behave today. Exclude-all and force-drop need an owner. See D1 and D2 for
  who owns a migrated fixture and what anonymous clients may do.

### 3.3 Migration of existing fixtures

| Existing state | After the firmware update | Saved state |
| --- | --- | --- |
| Standalone (no mesh) | Unowned solo mesh at the first boot. Ownership is taken in the app (D1) | Untouched: effects, keypoints, maps, Wi-Fi credentials, schedules, kiosk config, certificates. These are per-device files, not mesh state |
| Already in a mesh | Unchanged: same mesh id, keys, roster and groups | Untouched |
| A dev mesh (no admin key) | Stays as is; shown as "unowned" | Untouched |
| Kiosk on | Unchanged. The kiosk gate still runs first (§6.6) | Untouched |

- **No re-provisioning.** Wi-Fi, certificates and device pins stay. A fixture moves into a
  bigger mesh the way it does today (leave with the provisioner token, then join), and only
  its claim and cue are dropped. The effect keeps running.
- **Merging two owned solo meshes**: "Add to <mesh>" on a fixture this phone owns. A
  fixture someone else owns asks for that owner's share link first (existing flow).

## 4. Identities and rights

### 4.1 Principals

A **principal** is a P-256 key the mesh knows. Its id is the existing 8-byte `KeyHash`.

| Principal | Key | How it gets access | Rights (§4.2) |
| --- | --- | --- | --- |
| **Owner (admin)** | the admin key, derived from the admin secret | creating or taking ownership; a "Full admin" share | all |
| **Manager** (today's delegate) | its own key + `Delegation` | "Access you can take back" share | `CONTROL \| MANAGE` (`FORCE` optional) |
| **Controller** (new) | its own key + `Delegation` | new share kind "Can control" | `CONTROL` |
| **Bridge / host player** | its own delegate key (#705) | "Add bridge to mesh" (#709) | `CONTROL \| MULTIPLEX` |
| **Anonymous** | none | any LAN or BLE client that does not unlock; old apps; scripts | read; control unclaimed fixtures if the mesh allows it (D2) |

- **The provisioner token is not a principal.** It stays device-local: leave or
  re-provision one fixture, as in D-324. It never claims anything.
- **The kiosk owner secret is unchanged.** Kiosk visitors are anonymous principals behind
  the kiosk gate.

### 4.2 Rights: `Delegation` v2

`SMdeleg2 ‖ mesh ‖ key ‖ not_after ‖ rights (u8)`, 139 B, signed by the admin key.

| Bit | Right | Lets the principal |
| --- | --- | --- |
| 0 | `CONTROL` | claim, control, cue |
| 1 | `MANAGE` | admit, remove and group fixtures (today's delegate) |
| 2 | `FORCE` | force-drop other principals' claims. Never lockout: lockout is admin-only |
| 3 | `MULTIPLEX` | assert a sub-client id under its own key (the bridge's clients, §4.3) |

- A v1 certificate is read as `CONTROL | MANAGE`, so today's delegates keep what they have.
- Members that don't know v2 refuse it. The app therefore issues v2 certificates only once
  every member advertises `claims` (§8.6).

### 4.3 Sub-clients behind a multiplexing gateway

The bridge (and later the host player) serves many apps and MCP sessions over one mesh
session. A claim therefore names `(principal, sub)`:

- `sub` is a u16 the bridge assigns per live `client_id` and per MCP session, with a 12-byte
  label ("Stage iPad", "agent").
- Fixtures trust `sub` only under a principal with `MULTIPLEX`. The bridge keeps its
  sub-clients apart; a fixture cannot check that.
- The bridge maps its relay credentials to subs: personal tokens (`spl_pt_…`) and LAN
  tickets. **Managed API keys never leave the bridge or the relay**; a sub-client is only a
  name and a number.

### 4.4 Custom integrations

| Path | Auth | Recommended for |
| --- | --- | --- |
| **MCP or the live protocol through the bridge** | relay personal token or LAN ticket → a bridge sub-client | everything now: Home Assistant, show controllers, scripts |
| **Direct to a fixture gateway** with a Controller certificate | the integration's own key, from a "Can control" share link (`#/share`, kind `integration`) | later; for setups without a bridge. Each one uses a gateway slot |
| **Anonymous on the LAN** | none | read-only, or unclaimed control when D2 allows it |

## 5. Gateways

### 5.1 Kinds

| Gateway | Client slots | Reaches members by | Notes |
| --- | --- | --- | --- |
| C6 fixture | 1 wss + 1 BLE | its radio | Each slot needs its own `GatewaySession` (today: one per fixture, §5.4) |
| P4 + C6 fixture | 2 wss + BLE (front end) | the C6 front end's radio (#653) | |
| Bridge (Pi) | unlimited (relay + LAN `/live`) | Phase A: one LAN fixture gateway per mesh (#705). Phase B: its own radio (`pimesh`, #704) | multiplexing (§4.3) |
| Host player | unlimited (its wss server) | the IP leg through a fixture (#720) | multiplexing; later |

### 5.2 How a client picks a gateway

Every member's status gains `slots_free` (wss, BLE) and the principal hash on each slot
(§8.4), so any gateway knows which slots are free across the mesh. The app tries, in order:

1. **A paired bridge** that is in this mesh and reachable (LAN, then relay). It never
   competes for a lamp's slot.
2. **The fixture it is already connected to**, if this connection is unlocked.
3. **A fixture with a free slot**, nearest first (one hop, best RSSI), P4 before C6.
4. **BLE** to a nearby fixture. The BLE slot is separate.
5. **None free**: the "All gateways busy" sheet names who holds each gateway and suggests a
   bridge. It never takes a slot silently.

A solo fixture has one or two slots, so step 5 is the familiar "another phone is connected"
case, now with that phone's name instead of `ECONNREFUSED`.

### 5.3 Slot rules (postmortem fixes made structural)

- **Only control traffic is activity.** Pings, `time_sync_ping`, claim renewals and status
  polls don't reset the 15 s idle clock (postmortem fix 2).
- **Takeover stays, and costs nothing.** Claims live in the fixtures, not in the gateway
  connection. A client that loses its slot reconnects through another gateway and keeps its
  claims within their lease. It does not re-dial the gateway it lost for 60 s, which
  prevents the ping-pong in RC2.
- **Refused means busy.** `ECONNREFUSED` is reported as "busy with <name>" and is never a
  reason to sweep the LAN (postmortem fixes 1 and 5).
- **The bridge yields.** It holds no per-lamp sessions (§10.1).

### 5.4 Firmware changes for many gateways

| Change | Where | Cost (C6) |
| --- | --- | --- |
| One `GatewaySession` **per connection slot**, not per fixture: two gateways' sessions can live on one fixture (wss + BLE) | `stack.rs:304`, `mesh_gw.rs` | +~0.6 KB heap, only while the second slot is unlocked (roster 16 × 26 B + grant) |
| Member `SESSIONS` 2 → 4 (C6), 8 (P4, Pi) | `admin.rs:70`, `DELEGATIONS` with it | +~0.45 KB per C6 member (2 × (80 B session + 140 B certificate)) |
| When all session slots are full, refuse a new grant (`MESH_ADMIN_BUSY` + the holders) instead of evicting the one that expires first | `admin.rs:625` | — |

Each extra gateway session costs every member one ECDSA verify plus one ECDH (~55 ms on a
C6, off the render path, M7). Switching gateways costs the same once. That is fine for
failover, and the reason clients shouldn't hop gateways casually.

### 5.5 Failover

1. A gateway drops: the TCP connection or BLE link is lost, or `MeshResult`s time out
   twice.
2. The client picks the next gateway (§5.2), unlocks with a grant for it, and sends
   `claim.renew` to all. Each fixture renews the claims this holder still has.
3. A live fader keeps its latest-wins state and resends it on the new path. Expect a gap of
   ~1–3 s; effects keep running meanwhile.

Leases (60 s by default) are long enough to cover a failover several times over.

### 5.6 Consistency and partitions

| State | Source of truth | Ordering | Partition behaviour |
| --- | --- | --- | --- |
| A fixture's claim | that fixture | arrival order at the fixture (mesh dedup gives exactly once) | Each side enforces its own fixtures' claims. A steal or acquire reaches only fixtures it can reach. Leases run on each fixture's own monotonic clock, so a partition can't extend one |
| A fixture's cue and decks | that fixture | arrival order | as above; a cue's "go" reaches what it reaches, and stragglers report `missing` |
| Lockout, mesh claim policy | admin-signed, persisted on every member | generation = (mesh seconds, gateway node id, counter), as #721's `SetMode` | A member that missed it gets it from the gateway's grant broadcast, and from the generation in beacon summaries (§5.6 of mesh.md) once the partition heals |
| The view (who holds what) | a cache on each gateway and app, fed by status (on change and every 10 s) | per-fixture `claim_gen` | A stale view only produces a refused request, never a wrong grant |

**Why not a leader or a replicated table.** A leader (the admin's gateway or the bridge)
would add an election, a failure mode when it is gone, and a second authority beside the
fixture, which still has to enforce. A replicated table with HLC ordering would need
convergence logic on a C6 for state that only one fixture can act on. Per-fixture authority
needs neither; the cost is that multi-fixture acquires are not atomic (§6.4).

## 6. Claims

### 6.1 The record (one per fixture)

```text
Claim {                      // 40 B, RAM only
  holder:   KeyHash  (8)     // principal; ANON for an anonymous claim (D2)
  sub:      u16              // sub-client under a MULTIPLEX principal; 0 = itself
  label:    [u8; 12]         // "Stage iPad"
  hard:     bool
  scope:    u8               // §6.3; default all
  deadline: local monotonic ms (lease end)
  lease_s:  u16              // the holder's renewal interval × 3
  created:  u32 mesh s
  renewed:  u32 mesh s
  gen:      u16              // bumps on every change; in status
}
```

- **One holder per fixture.** Sharing a fixture between two people is done with a soft
  claim, not with co-holders.
- **Claims are RAM-only.** After a reboot a fixture is unclaimed until the holder's next
  renewal, which re-acquires it if it is still free. Persisting claims would cost a flash
  write per acquire; the lockout is what must survive a reboot (§6.5).

### 6.2 Operations

| Op | Who | Effect | Holder is told |
| --- | --- | --- | --- |
| `acquire{hard, lease_s, label, scope}` | principals with `CONTROL`; ANON if D2 allows | granted if free, already the holder's, or soft-held by someone else (a **steal**); refused if hard-held by another or locked out | `granted` / `refused{holder, hard, left_s}` |
| `renew` | holder | pushes the deadline out. Sent as one broadcast to "all"; members it doesn't concern ignore it. Re-acquires if the fixture rebooted and is free | — |
| `release` | holder | clears the claim | — |
| `steal` (an `acquire` over a soft claim) | as acquire | the old holder loses it | old holder: `claim_event{lost, stolen_by}` |
| `force_drop{fixtures, holder?}` | admin; principals with `FORCE` | clears the claim, hard or soft | `claim_event{lost, forced_by}` |
| `lockout{exempt[≤4], until?}` | admin only | §6.5 | every holder: `claim_event{lost, lockout}` |
| `lockout_end` | admin only | ends it | — |
| expiry | the fixture | the deadline passed | `claim_event{lost, expired}` |

**Telling the holder.** The fixture can't reach a client directly. It floods a small
`ClaimEvent` (fixture, holder hash, sub, reason, by) to gateways. Each gateway pushes it to
the connections whose principal matches, and the bridge to the matching sub. The status
record (§8.4) is the backstop: the holder's app sees the change within one status interval
even if the event is lost.

### 6.3 What a claim gates

| Class | Arms | Unclaimed | Held by me | Held by another | Lockout, not exempt |
| --- | --- | --- | --- | --- | --- |
| **Show control** | `submit_effect` with activate, `set_effect`, `set_uniforms`, `set_crossfade`, `blend_keypoints`, keypoint recall, `set_brightness`, `set_power`, `set_fx_state`, `set_texture`, cue ops | allowed: `CONTROL`, or ANON per D2 | allowed | refused `claimed{holder, hard, left_s}` | refused `locked_out` |
| **Output takeovers** | mapping capture, `fx_debug_*` pause/step, video stream | needs a claim (one is taken implicitly, hard, for the session) | allowed | refused | refused |
| **Library writes** that don't change the output | `save_keypoint`, `delete_keypoint`, stored-effect writes | `CONTROL` | allowed | allowed | refused |
| **Configuration** | names, maps, pose, Wi-Fi policy, OTA, schedules, colour correction, fps, transitions, kiosk | by role, as today (owner/`MANAGE`, the provisioner token, or anyone on an unowned fixture). Not claim-gated | | | owner only |
| **Reads** | `get_*`, `list_*`, status | always | | | always |
| **Physical inputs** | the lid touch sensor | always: someone at the lamp wins | | | always |

- **Schedules** are skipped while a hard claim is held, and run when the fixture is
  soft-claimed or free (D7). This replaces `SetSchedule.hold_s`: a hard claim *is* the
  hold.
- **The check is one compare** of (principal, sub) on every control arm, ahead of the live
  mailbox, so live control pays nothing measurable.

### 6.4 Conflict rules

| Existing | Request from Y | Result |
| --- | --- | --- |
| none | any acquire | Y holds it |
| X, soft | Y acquire (soft or hard) | Y holds it; X is told `stolen` |
| X, hard | Y acquire | refused `claimed{X, left_s}` |
| X, any | Y with `force` (admin or `FORCE`) | dropped; then Y may acquire |
| X | X acquire with another kind or lease | updated in place (upgrade or downgrade) |
| lockout active | Y not exempt | refused `locked_out` |

- **Multi-fixture acquires are not atomic.** Each fixture answers for itself, and the
  `MeshResult` lists the result per fixture. The client library offers `allOrNothing`:
  if any target refuses, it releases the ones it got. This runs in the shared TS client, so
  the app, the agent and the bridge behave alike.
- **Two clients racing for the same set** with `allOrNothing` can both back off. They retry
  after a random 100–400 ms, and the second attempt then sees the first one's claims in
  status. That is good enough for humans; agents get a clear "held by X".

### 6.5 Exclude all (lockout)

- **Admin-only.** A signed mesh-wide command on the `MEMBERSHIP` port, with per-receiver
  MACs like every admin command. It carries `exempt[≤ 4]` principal hashes (the admin
  always is) and an optional `until` in mesh time.
- **On each member:** every non-exempt claim is dropped (holders are told), and anonymous
  control and non-exempt acquires are refused with `locked_out`. Persisted in `mesh.bin`
  (one small write).
- **Ends** when the admin sends `lockout_end`, when `until` passes, or when the fixture
  leaves the mesh. It survives reboots (D6).
- **The effect keeps running**, as for any claim change.
- **On a solo mesh** it is the same command, applied locally: "only my phone can drive this
  lamp".
- **Recovery** if the admin's phone is lost: another full admin ends it. Failing that, the
  USB console's `mesh admin reset`, as today.

### 6.6 Gate order on a fixture

`kiosk gate` → `claim gate` → handler. Kiosk is the outer policy for unattended installs
and is unchanged. Relayed member dispatch skips the kiosk gate today (`SRC_INTERNAL`); the
claim gate applies on both paths. For a relayed command, the principal is taken from the
gateway's session (the grant's `by`: admin or delegate hash) and the sub from the command.

### 6.7 When a claim ends, nothing blinks

A drop, steal, expiry, force-drop or lockout changes **who may send the next command**,
nothing else:

- the effect, its live (uncommitted) uniform values, the crossfade position and brightness
  stay exactly as they are on the next frame. Live values are not reverted to the last
  committed ones;
- an armed cue whose holder lost the claim stays loaded on its deck and becomes unowned.
  The next holder can fire it or cancel it. A fade in progress runs to its end;
- a debugger pause or mapping capture ends the way it does when its session closes today.

### 6.8 Audit log

- **On each fixture:** a ring of the last 16 claim events, 12 B each (mesh s, op, holder
  prefix, sub, actor prefix): 192 B. Read with `claim.log` (one reply).
- **On the bridge:** every event it sees, with names, in its journal (30 days).
- **In the app:** Stage ▸ "History" merges the two. It shows who took what from whom,
  force-drops and lockouts.

## 7. Cues, decks and the crossfader

### 7.1 Per-fixture state (unchanged hardware model)

- Two decks, A and B, and one crossfade position `x` (0 = A, 1 = B) with a blend mode.
- The **live deck** is the side `x` rests on. The other deck is **idle**: empty, parked (the
  rollback target, as in the bridge's deck model), or holding a cue.

### 7.2 A cue

```text
Cue {               // 16 B per fixture
  id:     u32       // holder-chosen, unique per holder
  holder: KeyHash prefix (4) + sub
  deck:   u8        // the idle deck it loaded
  state:  Loading | Armed | Fading | Done
}
```

- **Prepare** (`cue.prepare{id, deck?, effect, uniforms?}` to targets): the effect goes out
  as an M6 share with `hold` (no apply). Each target loads it onto its **idle** deck, so the
  live deck is never touched. It answers `armed` once loaded. The targets must be claimed by
  the cue's holder; the app takes soft claims on unclaimed targets as part of the flow.
- **One cue per fixture**, because a fixture has one idle deck. Cueing a fixture that
  already has a cue replaces it, if it is the same holder's (D9).
- **Fire, timed** (`cue.go{id, at_ms, duration_ms, curve, to}`): each fixture in the cue
  ramps `x` from where it is to `to` (default: the cued deck's side) over `duration_ms`,
  starting at `at_ms` on the show clock. The ramp runs inside the fixture (new firmware:
  start, end, duration and curve; ~20 B in the player). One small command does the whole
  fade, so every member moves on the same frame, with no stream to keep up.
- **Fire, manual** (a fader or MIDI): `set_crossfade{position, cue}` over the live channel
  (latest-wins, [live-control.md](live-control.md)). Fixtures not in the cue ignore it.
- **Done.** When `x` reaches the cued deck's side, the cued deck becomes live, the old live
  deck is parked as the rollback target, and the cue record clears. This matches the
  bridge's existing `cueDeck` / `liveCrossfade` semantics, so `rollback_effect` keeps
  working.
- **Cancel** (`cue.cancel{id}`): the cue tag is dropped and the deck parks. If a fade is in
  progress, it stops where it is; there is no jump.

Disjoint cues coexist: One performer cues B on fixtures 1–3 while another cues A on fixture 4. Each
crossfader moves only its own cue's fixtures. That is the owner's "only those go".

### 7.3 Visibility

Every fixture reports in its claim status (§8.4): the effect id on each deck (an 8-byte
blob hash prefix), the crossfade position (u8), the blend mode, its cue (id, state, holder)
and its claim. Every app sees all of this with no extra queries. The app names effects from
its library, or from the hash; an unknown one is fetched on demand with `get_effect` over
the mesh.

### 7.4 Synchronised start

- `at_ms` is on the show clock the mesh already distributes (`TIME_BASE`, M4/M7). With
  #678 it is also wall-clock schedulable.
- Members not yet `armed` at `at_ms` jump in late, at the current point of the ramp, not
  from the start, so they converge with the others. They are reported as `late` in the
  `MeshResult`.
- `lead_ms` defaults to the mesh's 150 ms (`MESH_LEAD_MS`).

## 8. Protocol

### 8.1 New arms

Numbers are chosen in the PR (parallel PRs often grab the same next free number). Today the highest are ClientMessage 142 and ServerMessage 72.

```protobuf
// ClientMessage arm (proposed 143). Sent to the gateway directly, or inside mesh_send.
message ClaimOp {
  uint32 sub = 1;                 // honoured only under a MULTIPLEX principal
  string label = 2;               // <= 12 bytes on the wire to members
  oneof op {
    ClaimAcquire acquire = 3;     // {hard, lease_s, scope}
    ClaimRenew renew = 4;
    ClaimRelease release = 5;
    ClaimForceDrop force_drop = 6;  // {holder?}
    MeshLockout lockout = 7;      // {exempt (<= 4 key hashes), until_s?, end}
    CuePrepare cue_prepare = 8;   // {id, deck?, effect_id, uniforms?}; the .fxb goes as an M6 share
    CueGo cue_go = 9;             // {id, at_ms, duration_ms, curve, to}
    CueCancel cue_cancel = 10;    // {id}
    ClaimLogGet log = 11;
  }
}

// ServerMessage arm (proposed 73).
message ClaimInfo {
  oneof v {
    ClaimResult result = 1;       // per fixture: granted | refused{holder, hard, left_s} | locked_out
    ClaimEvent event = 2;         // pushed: lost{expired | stolen_by | forced_by | lockout}
    ClaimLog log = 3;
    MeshClaims table = 4;         // get_mesh{claims}: every member's ClaimStatus, paged
  }
}
```

- `SetCrossfade` gains `uint32 cue = 5`. 0 means today's behaviour: the fixture's own
  crossfade, if the sender may drive it.
- `MeshTargets` gains `uint32 cue = 4`. Members test their own cue id, as they test group
  membership, so one broadcast reaches a cue of any size.
- `Delegation` v2 (§4.2) and `MeshUnlock` carry it.
- Error codes: `claimed`, `locked_out`, `no_claim_right`, `cue_unknown`.

### 8.2 Checklist for adding the arms (from past breakage)

- Both exhaustive `CMsg` matches in `firmware/player/tests/phone_client_frames.rs`
  (`arm_name` and the reply expectation). Build the full host Rust test set, not a subset.
- `kiosk_ffi.rs` `classify`: claim ops are **Refuse** under kiosk; cue fire is **Play**.
- `gateway.rs` `RELAYED` and `web/src/net/mesh.ts` `MESH_RELAY_TYPES` += `claim_op`.
- Keep the new arms out of `proto_examples` (the Pydantic golden trap). Web-local types go
  in `web/src/net/proto.ts`; regenerate `ledmapper_pb.ts` with `gen_ts.sh`.
- Stubs for any new C++ hook in every host binary that links `player_ffi_host`.

### 8.3 Mesh ports

- Claim ops travel on `CONTROL` as admin-class commands (per-receiver MACs, M7). The member
  takes the principal from the session, never from the payload.
- `ClaimEvent` and the claim status travel on `STATUS` (group key; they are reports, not
  authority).
- Lockout travels on `MEMBERSHIP` (admin key; persisted; generation-ordered).
- No new port is needed.

### 8.4 Claim status record

A separate status packet (tag `0x25`, next to topology's `0x24`), so older gateways keep
reading the 27-byte status:

| Field | Bytes |
| --- | --- |
| claim gen, lockout gen | 2 + 2 |
| holder prefix, sub, hard, left_s | 4 + 2 + 1 + 2 |
| deck A, deck B effect hash prefix | 4 + 4 |
| crossfade (u8), mode, cue id, cue state | 1 + 1 + 4 + 1 |
| slots: wss free, BLE free, slot principals (2 × 4) | 1 + 1 + 8 |
| **total** | **38 B** |

It is sent on change (debounced to 4 Hz) and every 10 s.

### 8.5 RAM (C6)

| Item | Where | Bytes |
| --- | --- | --- |
| Claim, cue, lockout (exempt 4 × 8), ramp | player, static | ~130 |
| Audit ring | player, static | 192 |
| Member sessions 2 → 4 | mesh block (radio on) | ~450 |
| Second gateway session | heap, only while unlocked | ~600 |
| Claim status cache on a gateway (roster 16 × 38) | mesh block | ~610 |
| **Solo fixture, always** | | **~320** |
| **Meshed C6, steady** | | **~1.4 KB** (+0.6 KB while a second slot is a gateway) |

For scale: the floor at the 2048-LED max config is 24 KB (`ram-budget.md`), and the mesh
block is 17.7 KB. The new static part should come out of `.bss` slack measured in the PR.
The mesh-block parts follow the mesh's existing heap check (`MESH_ADMIN_NO_MEMORY`).

### 8.6 Compatibility

| Combination | Behaviour |
| --- | --- |
| New app, old firmware | No `claims` in `welcome.features`. The tile shows "Anyone can control this (update to share control)". The app drives it directly as today, and Stage lists it without a claim |
| Old app, new firmware | The old app is anonymous unless it unlocks. It works on unclaimed fixtures when D2 allows it, and gets an error (`claimed`) otherwise. An old app holding the admin secret unlocks as the admin, which still needs `force` to override a claim |
| Mixed mesh | The gateway sends claim ops only to members that advertise `claims` (a status feature bit). Old members are listed as "not shareable". The app issues `Delegation` v2 only once every member has `claims` |
| Old bridge | Its Show Mode lock keeps working on its own sessions. A new bridge maps the lock onto a hard claim (§10.1) |
| Old agent | Anonymous, direct; as above |

## 9. App UI

### 9.1 Stage replaces three screens

| Today | After |
| --- | --- |
| Show Mode (`showMode.ts`, one connected fixture) | Stage with that fixture selected; the crossfader view of a cue |
| Live via bridge (`bridgeLive.ts`) | Stage, with the bridge as the gateway (the connection pill says so) |
| Device ▸ live controls; the Mesh section's "Control the whole mesh" switch | Stage's fixture selection; the switch is removed |
| Mesh section (members, admit, map) | Unchanged, plus **Control & access** for admins (§9.5) |

**A single fixture is a Stage with one tile.** The grid collapses into the header, and every
flow (take control, cue, crossfade, history) is the same code path, with targets = {it}.

### 9.2 Stage

```text
┌ Stage ───────────────────────── via Bridge · LAN 12 ms ▾ ┐
│ Living room mesh · 5 fixtures                [Select]    │
│ ┌───────────┐ ┌───────────┐ ┌───────────┐ ┌───────────┐  │
│ │ Coil      │ │ Spudnik   │ │ Kish      │ │ Tegani    │  │
│ │ ● You     │ │ ● You     │ │ ◆ iPad    │ │ ○ Free    │  │
│ │ A Ember   │ │ A Ember   │ │ A Storm   │ │ A Ember   │  │
│ │ B Aurora ◂│ │ B Aurora ◂│ │ B —       │ │ B —       │  │
│ │ ▰▰▱▱▱ 40% │ │ ▰▰▱▱▱ 40% │ │ A         │ │ A         │  │
│ └───────────┘ └───────────┘ └───────────┘ └───────────┘  │
│  ● yours (soft)  ◆ hard  ○ free  ◂ cued                  │
│                                                          │
│ Who's in control                                         │
│  ● You · soft · Coil, Spudnik                     ›      │
│  ◆ Stage iPad · hard · Kish · 3 h 52 m left      ›       │
│                                                          │
│ Cues                                                     │
│  Cue 1 · You · Aurora → B · Coil, Spudnik · Armed  ›     │
│                                                          │
│          [ Cue an effect ]        [ History ]            │
└──────────────────────────────────────────────────────────┘
```

- A tile tap opens that fixture's sheet: what it runs, who holds it, and the uniforms when
  it is yours.
- **Cues** rows open the crossfader for that cue (§9.4).
- Colour and shape both mark the claim kind; the legend is always visible. Phone: a 2-column
  grid. Desktop: 4–6 columns with "Who's in control" in a side column.

### 9.3 Taking control (dedicated flow, one decision per screen)

1. **Select** fixtures on Stage (tap tiles; "All free" and room chips).
2. **Take control** sheet:
   - free fixtures are listed as "will be yours";
   - soft-held ones as "will be taken from Stage iPad";
   - hard-held ones as "can't: held by Stage iPad until 22:10", greyed out, with nothing to tap.
3. **How**: *Shared* (soft: others can take over; the default) or *Exclusive* (hard), plus
   *For how long* when exclusive (15 min, 1 h, 4 h, until I release). One choice per row.
4. **Done**: Stage, with the tiles now marked as yours.

Touching a control on a free fixture takes a soft claim silently and shows a toast ("You're
now controlling Coil"). Touching one that is soft-held by someone else opens step 2 for that
fixture, so a takeover is never silent.

### 9.4 Cueing (dedicated flow)

```text
 1 Fixtures            2 Effect               3 Review                 4 Crossfader
┌────────────────┐   ┌────────────────┐   ┌──────────────────────┐   ┌──────────────────────┐
│ Pick fixtures  │   │ Pick an effect │   │ Aurora → deck B      │   │ Cue 1 · Aurora       │
│ ☑ Coil (yours) │ → │ (library, with │ → │ on Coil, Spudnik     │ → │ Coil, Spudnik        │
│ ☑ Spudnik      │   │  previews)     │   │ Kish: held by iPad,  │   │ A ━━━━━━o━━━━━━━ B   │
│ ☐ Kish (iPad)  │   │                │   │ left out             │   │                      │
│ ☐ Tegani free  │   │                │   │ [ Load the cue ]     │   │ [ Go · 5 s ▾ ]       │
└────────────────┘   └────────────────┘   └──────────────────────┘   │ Cancel cue           │
                                                                     └──────────────────────┘
```

- Step 3 shows per-fixture loading progress (loading → armed). Step 4 appears once they are
  all armed, or after "Continue with N armed".
- The crossfader moves only the cue's fixtures. **Go** runs the timed fade (§7.2), with the
  duration and curve in one dropdown. Fader, Go and Cancel each get a full-width row.
- MIDI maps to "the open cue's crossfader" and "Go", as Show Mode's bindings do today.

### 9.5 Admin: Mesh ▸ Control & access

```text
┌ Control & access ───────────────────────────────┐
│ Stage iPad · Exclusive · Kish · 3 h 52 m     ›  │
│ Bridge · agent · Shared · Tegani             ›  │
│ ─────────────────────────────────────────────   │
│ People with access                           ›  │
│ History                                      ›  │
│ ─────────────────────────────────────────────   │
│ [ Lock everyone else out › ]                    │
└─────────────────────────────────────────────────┘
```

- A claim row opens a sheet whose single action is **Release Stage iPad's control of Kish**
  (force-drop), with "the effect keeps running" stated under it.
- **Lock everyone else out** is a flow:
  1. what happens (every claim ends, effects keep running, others can only watch);
  2. who stays in (you, plus up to 3 people with access);
  3. until when (until I end it, 1 hour, until 06:00);
  4. confirm.
- While a lockout is active, a banner on Stage reads "Locked: only you can control ·
  End lockout". Others see "Locked by <owner>".
- **People with access** gains the share kind "Can control" (a Controller certificate)
  alongside today's kinds.

### 9.6 Connection pill and gateway sheet

- The pill names the gateway: "via Bridge · relay 95 ms", "via Coil (Wi-Fi)",
  "via Coil (Bluetooth)".
- Tapping it opens the gateways: each fixture's free slots and who holds the others. "Use
  this one" switches. "All busy" shows the §5.2 step 5 sheet.

### 9.7 Checks when built

Screenshots of Stage, both flows, the admin section and the busy sheet: phone and desktop,
light and dark, through the Playwright screenshot tool. No row holds more than one primary
button.

## 10. Agent and MCP

### 10.1 The bridge as a multiplexing gateway

- **One session per mesh**, to a LAN gateway fixture (#705's path), unlocked with its
  delegate grant. Later it relays over its own radio and holds no lamp session at all.
- It stops holding a session to every lamp while an app is attached (`syncHolds`). This is
  postmortem fix 3, made structural.
- Live apps and MCP sessions become sub-clients (§4.3). The **Show Mode lock** becomes a
  hard claim held by that sub-client. `DeviceSession.assertUnlocked` asks the claim cache,
  so its "held by Stage iPad" errors stay the same.
- The hub gains a mesh route: a player in a mesh is addressed through its mesh's gateway
  with `mesh_send`; a solo-mesh player is its own gateway. `hub.each` remains for
  non-meshed old firmware.
- `prepareSchedule` and `each` take per-fixture deadlines, so one silent lamp never blocks a
  call (postmortem fix 6).

### 10.2 Tools

| Tool | Change |
| --- | --- |
| `list_claims` (new, read) | per player: holder, kind, time left, cue, both decks, crossfade |
| `claim` (new) | `players, exclusive?, minutes?, take_over?` → per-player result. Taking over a soft claim needs `take_over: true`; a hard claim is refused with the holder's name |
| `release` (new) | `players?` (default: all of this session's) |
| `cue_effect` (new) | `players, effect_id \| source \| library_id, uniforms?` → cue id, per-player armed |
| `go` (new) | `cue, seconds, curve, at?` |
| `crossfade_to` | Now `cue_effect` + `go` on its players, keeping its signature. It soft-claims free players itself, and fails clearly on held ones |
| `rollback_effect`, `list_decks` | Unchanged semantics; served from the claim status |
| every write tool | soft-claims free players itself; refused on players held by others, naming the holder |

There are no admin tools (force-drop, lockout) over MCP (D10).

## 11. Testing

| Level | What |
| --- | --- |
| Rust host | The claim core: the conflict table, leases on a fake monotonic clock, steal, force, lockout persistence and generations, gate per arm class, no output change at any transition (frame-equality test). The cue state machine and the in-firmware ramp curve |
| meshsim | Two gateways and two clients racing for overlapping sets (with and without `allOrNothing`), a partition plus a steal on one side, a lockout during a partition, then healing. Gateway failover keeping claims. A 64-member cue going on one frame |
| TS | Gateway selection, the claim cache from status, the Stage model, flows (DOM tests), the agent tools against a fake mesh |
| HITL `claims_netstack` | One C6: a phone over wss and a second client over BLE. Acquire, steal, hard refuse, expiry, lockout across a reboot. **Gate: no late frames and no output change at any claim transition**, plus the DUT serial log on failure |
| HITL `claims_mesh` | Three C6s; client 1 on a (wss), client 2 on b (BLE). Cue on {a, b}, Go: c unchanged; a and b on the same grid frame (spread < 2 ms); a force-drop mid-fade with the fade finishing; failover from a to c keeping the claims |
| HITL `bridge_claims` | The bridge plus two live sub-clients and an MCP session, one gateway session: no slot refusals on the other lamps (the postmortem regression) |

## 12. Phased plan

Each step ships alone and keeps today's behaviour for anything that doesn't advertise the
new feature. Sizes: S < 300 lines, M 300–1000, L > 1000.

| # | PR | Depends on | Size | Tests |
| --- | --- | --- | --- | --- |
| 0a | **Agent: refused = busy** (no sweep, retry ~5 s, name the holder); per-lamp deadlines (postmortem fixes 1, 5, 6) | — | S | agent unit |
| 0b | **Firmware: only control traffic is activity** for idle takeover (postmortem fix 2) | — | S | host + HITL takeover |
| 1 | **Solo mesh**: the logical layer without the radio; auto-create an unowned solo mesh at boot; the radio comes up on the second member and goes down after the last one leaves | — | M | host; HITL: OTA a standalone fixture, check that nothing is lost and maps/keypoints are kept |
| 2 | **App: one control path.** Everything goes through `mesh_send`, solo included; remove the whole-mesh switch and the `NO_MEMBERS` fallback; "Make this phone the owner" | 1 | M | TS; HITL on a solo fixture |
| 3 | **Rights**: `Delegation` v2, Controller share kind, the session principal visible to the player core | — | M | host, TS |
| 4 | **Claim core (firmware)**: record, gate, lease, soft/hard, force, audit ring; direct and solo paths | 1, 3 | M | host; HITL `claims_netstack` (wss + BLE) |
| 5 | **Claims over the mesh**: relay allow-list, claim status `0x25`, `ClaimEvent`, renew to all | 4 | M | meshsim races and partitions; HITL `claims_mesh` (claims part) |
| 6 | **Many gateways**: a gateway session per slot, member `SESSIONS` 4, `slots_free` in status, refuse rather than evict | 5 | M | meshsim; HITL: two gateways at once |
| 7 | **Lockout** | 5 | S–M | host; HITL across a reboot |
| 8 | **Cues + the in-firmware crossfade ramp**, `MeshTargets.cue`, `SetCrossfade.cue`, deck fields in the claim status | 5 | M | host; HITL `claims_mesh` (cue part, same frame) |
| 9 | **App: Stage, read-only** (who controls what, decks, faders, history) and the gateway pill and sheet | 5 (8 for decks) | M | TS; screenshots |
| 10 | **App: take control + cue flows**, crossfader on a cue, MIDI | 8, 9 | L (split UI / model) | TS; screenshots; HITL phone (amd-rig) smoke |
| 11 | **App: Control & access** (force-drop, lockout flow, "Can control" share) | 7, 9 | M | TS; screenshots |
| 12 | **App: gateway selection and failover** | 6, 9 | M | TS; HITL failover |
| 13 | **Bridge: one session per mesh, sub-clients, Show lock → hard claim, hub mesh route** | 5, 6 | L (split agent / bridge) | `live_e2e_test`; HITL `bridge_claims` |
| 14 | **MCP claim and cue tools**; `crossfade_to` on cues | 8, 13 | M | agent unit; HITL |
| 15 | **Retire** Show Mode's direct path and `bridgeLive.ts` once Stage has parity | 10, 13 | M | screenshots |
| 16 | Later: the host player as a multiplexing gateway; direct integrations with Controller certificates | 6, #720 | M | |

Critical path for "two phones and the bridge each drive their own fixtures in one mesh":
0a/0b → 1 → 4 → 5 → 6 → 9 → 10 → 13.

## 13. Open PRs: fold, keep, supersede

None should be closed for this work.

| PR | What | Recommendation |
| --- | --- | --- |
| #721 open mode | any unmeshed fixture joins an open mesh as a full member | **Keep, land first.** With solo meshes, "not in a mesh" means "unowned solo". Discovery must treat an unowned solo mesh (no admin key, one member) as joinable, or open mode stops working. That one-line rule goes into step 1. Joiners obey the mesh's claims |
| #720 host player via a gateway's IP leg | | **Keep.** Step 16 builds the multiplexing gateway on it |
| #653 P4 as gateway | | **Keep, land before step 6.** P4 lamps are two-slot gateways |
| #678 mesh wall clock + group schedules | | **Keep.** Step 4 replaces `hold_s` with "a hard claim holds schedules" (D7). Cue `at_ms` can come from it |
| #544, #550, #551, #552, #553 (tree, TESLA, apply-then-verify, quarantine) | large-mesh live authentication | **Keep, independent.** Cue faders above 24 members use their live path. Claims don't depend on them |
| #709 "Add bridge to mesh" | admits the bridge and certifies its delegate key | **Keep, land.** Step 3 adds `MULTIPLEX` to the bridge's certificate. This flow is where that happens |
| #705 / #752 (merged): bridge in the mesh; Live via bridge | | **Superseded** in steps 13 and 15 (the `syncHolds` per-lamp sessions; `bridgeLive.ts`) |

## 14. Decisions for the owner

Each is one question; the recommendation is marked.

- **D1. Who owns a standalone fixture after the update?**
  - A: the first new app that connects becomes the owner, silently (TOFU).
  - **B (recommended):** nobody, until someone taps "Make this phone the owner". Until
    then it behaves as today.
  - C: a physical-presence step (BLE within reach plus a power-cycle window) is needed to
    become the owner.
- **D2. May anonymous clients (old apps, scripts, LAN clients without a key) control
  fixtures that nobody has claimed?**
  - **A (recommended):** yes, unless the owner turns on "Members only" or a lockout is
    active.
  - B: only on unowned fixtures.
  - C: never; read-only.
- **D3. How does a soft claim get taken over?**
  - **A (recommended):** only by an explicit claim. The app asks with a one-tap "Take over
    from Stage iPad" sheet, and agents pass `take_over`.
  - B: any control command from another client takes it implicitly.
- **D4. What does touching a control on a free fixture do?**
  - **A (recommended):** takes a soft claim silently, renewed while the app is open, and
    shows a toast.
  - B: takes a hard claim.
  - C: nothing; the user must use "Take control" first.
- **D5. How long does a claim survive its holder going silent (lease)?**
  - A: 60 s for every claim.
  - **B (recommended):** soft 60 s; hard chosen by the holder (15 min, 1 h, 4 h, up to
    12 h), so a show controller that crashes keeps the stage.
  - C: until released or force-dropped.
- **D6. Does a lockout survive a reboot, and how does it end?**
  - **A (recommended):** persisted; ends when the admin ends it or at an optional end time.
  - B: RAM-only; a power cycle ends it.
  - C: always time-limited (at most 12 h).
- **D7. Do schedules run while a fixture is claimed?**
  - A: no, while any claim is held.
  - **B (recommended):** not while a hard claim is held; yes while soft or free. A hard
    claim replaces `hold_s`.
  - C: always.
- **D8. How many gateways can a mesh have at once?**
  - A: keep 2 sessions per member; more clients go through the bridge.
  - **B (recommended):** 4 on a C6 and 8 on a P4 or Pi (+~0.45 KB per C6).
  - C: 8 everywhere (+~1.3 KB per C6).
- **D9. Can a fixture be in more than one cue?**
  - **A (recommended):** no, one cue per fixture (one idle deck). A new cue from the same
    holder replaces it; another holder needs the claim first.
  - B: queue cues; the next loads when the current one completes.
- **D10. May agents (MCP) force-drop claims or lock the mesh?**
  - **A (recommended):** no; admin actions only in the app.
  - B: yes, when the bridge's certificate carries `FORCE` (lockout stays app-only).
- **D11. Where is the claim state decided?**
  - **A (recommended):** on each fixture, for itself; gateways cache it.
  - B: a leader (the admin's gateway or the bridge) keeps the table and fixtures obey it.
- **D12. What happens to Show Mode and Live via bridge?**
  - **A (recommended):** Stage replaces both once it has parity (step 15).
  - B: keep Show Mode as a single-fixture power-user screen next to Stage.
- **D13. How do custom integrations authenticate?**
  - **A (recommended):** through the bridge now (MCP or live, relay token, a sub-client);
    direct "Can control" keys later (step 16).
  - B: direct "Can control" keys from the start.
