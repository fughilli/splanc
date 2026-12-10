# Multi-user control: one mesh model, many gateways, claims and cues

Status: design (this document). Nothing here is built yet. The owner's answers to the open
decisions (2026-12-07) are folded into every section; §14 lists them.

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
14. [Decisions (2026-12-07)](#14-decisions-2026-12-07)

## 1. Summary

- **Every fixture is always in a mesh.** A fixture with no mesh state makes itself a
  1-member closed **solo mesh** at boot. A solo mesh is the logical part only: mesh id,
  membership, admin key and the claim table. The radio part (`MeshStack`, ~17.7 KB of heap
  on a C6) starts only when a second member is added. So a solo fixture costs well under
  1 KB more than today.
- **Owning a fixture takes physical presence.** A new or migrated fixture is unowned, and
  anyone on the LAN may control it, as today. Becoming its owner needs two things: the
  phone is in Bluetooth reach, and the fixture was just power-cycled (a window of a few
  minutes after a power-on reset). The app walks through this in a dedicated "Become the
  owner" flow (§3.3, §9.7). The one other way in is **open mode**, a per-fixture setting
  that is on after flashing and after the over-the-air update alike (D-677): while it is
  on, the unowned fixture joins an open mesh by itself (trust on first use), and its owner
  turns it off afterwards (D-673). After upgrading, the app shows a note saying to turn
  open mode off for fixtures that shouldn't join meshes (§9.7).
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
- **Schedules pause under any claim.** While a fixture is claimed, soft or hard, its
  schedule doesn't run. It resumes at its next scheduled change once the claim ends. The
  app shows the pause and when it ends (§6.3).
- **Cues.** A cue loads an effect onto the idle deck of a set of fixtures, tagged with a
  cue id. A crossfade addressed to that cue moves only those fixtures. A timed "go" runs the
  fade inside each fixture from one show-clock instant, so all of them move on the same
  frame without a fader stream. A fixture can be in several cues: they **queue** on it, and
  the next one loads onto the idle deck when the current one completes (§7.2).
- **Everyone sees everything.** Every fixture adds a small claim-and-deck record to its
  status: holder, kind, time left, cue, the effect on each deck, and the crossfader
  position. The app's new **Stage** screen shows who controls what and what is cued. It
  replaces Show Mode, "Live via bridge" and the per-fixture live screens. A single fixture
  is just a Stage with one tile.
- **The postmortem's slot fight goes away by construction.** The bridge stops holding a
  session to every lamp. It holds one session to one gateway per mesh, or none once it
  relays over its own radio. That frees every other lamp's slot for phones. Five small
  postmortem fixes ship first, as step 0 (§12).
- **Agents may force-drop claims** when the owner allows it for that bridge (a setting in
  the app's new bridge administration screen, reflected as `FORCE` in the bridge's
  certificate). Lockout stays app-only (§10.3).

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
- **Unowned rules.** With no admin key, any client on the LAN may claim and control, which
  is how fixtures behave today (D2). Exclude-all, force-drop, "Members only" and share
  links need an owner.

### 3.3 Becoming the owner: physical presence (D1)

Owning a fixture lets someone lock everyone else out of it. So ownership of an unowned
fixture is given only to someone who can show they are at the fixture: **Bluetooth in
reach plus a power-cycle window.**

**Firmware state** (RAM only, nothing persisted):

| Field | Meaning |
| --- | --- |
| `owner_window_until` | local monotonic ms. Set to boot + **5 min** (D-674) **only on a power-on reset**: the cold branch of the reset-reason test `clock_begin()` already makes (`main.cpp`). Software resets, panics, watchdogs, OTA reboots and deep-sleep wakes don't open it |
| `owned` | the mesh has an admin key (derived from `mesh.bin`) |

- **Who may provision.** On an **unowned** fixture, `mesh_admin.provision` (take
  ownership) and `admit` of the fixture into another mesh are accepted only if both hold:
  the request arrived on the **BLE** slot, and `now < owner_window_until`. Otherwise the
  reply is `needs_presence{window_open: bool}`. Wi-Fi, the bridge and the mesh radio can
  never take ownership.
- **While the window is open**, BLE keeps advertising for its whole length, and the
  advertisement and the claim status (§8.4) carry an `ownable` flag. That lets the app
  show "ready to own" fixtures without connecting.
- **The window closes** when ownership is taken, when it times out, or when the fixture
  becomes owned some other way. It doesn't matter on an owned fixture: presence never
  replaces an existing owner. Losing the owner's phone is recovered as today: another full
  admin, or the USB console's `mesh admin reset`, which makes the fixture unowned again.
- **Giving up ownership** ("Release ownership" in the app, owner only) returns the
  fixture to an unowned solo mesh. A new owner then needs presence again.
- **Taking ownership** is the same `mesh_admin.provision` call "Create a mesh" makes
  today (same mesh id, a fresh admin key, the provisioner token is kept, D-324). The new
  firmware part is only the presence gate in front of it.
- **The provisioner token doesn't replace presence.** A phone that set the fixture up
  still needs the power-cycle to own it later. It is only a hint in the app ("You set this
  fixture up").

**First-time setup gets presence for free.** A factory-new fixture is set up over BLE
(Improv) right after its first power-on, so its window is already open. The setup flow's
last step offers "Become the owner" in the same BLE session; no extra power-cycle is
needed. A fixture with no Wi-Fi credentials keeps its window open until 5 min after Wi-Fi
setup completes, so a slow Wi-Fi join can't close it (D-674).

**Release notes.** An app older than this firmware can't take ownership (its "Create a
mesh" is refused with `needs_presence`, §8.6). The release notes for the step 1 firmware
say **"Update the app first"** (D-674).

**Open mode (#721) and unowned fixtures (D-673).** An open mesh admits any fixture "not
in a mesh", and the joiner learns that mesh's admin key. Whether an unowned fixture does
this is a **per-fixture setting, open mode**:

- **On by default after flashing.** A freshly flashed fixture has open mode on. It is
  stored with the device's own configuration (not mesh state), so leaving or joining a
  mesh doesn't change it.
- **On after the over-the-air update too (D-677).** An existing fixture updated to the
  step 1 firmware gets open mode on, the same as a fresh flash, whatever its ownership.
  The firmware needs no migration for this: a missing setting reads as on. What it means
  in practice: a standalone fixture (unowned solo after the update, §3.4) joins the first
  open mesh it hears until someone turns open mode off; a fixture already in a mesh is
  unaffected (it never discovers, see below), but keeps open mode on for the day it leaves.
  Because this can surprise people, the app shows a **note after upgrading** that tells
  the user to turn open mode off if they don't want their fixtures joining meshes (§9.7).
- **While it is on**, an unowned solo fixture listens for open adverts and joins the first
  open mesh it hears, **at any time**, not only in its power-on window. That join needs no
  presence step: it is the trust-on-first-use step, and the fixture ends up in (and owned
  through) that mesh. This is the one exception to the presence rule above. Presence gates
  `provision` and `admit` requests *sent to* the fixture; an open-mode join is the fixture
  choosing to join, which its configuration allowed.
- **The owner turns it off after trust on first use.** Once the fixture is owned (by the
  presence flow, or by joining an open mesh), its owner turns open mode off, so the lamp
  stays where it is. The ownership flow offers this as its own step (§9.7). It is a
  configuration change: anyone while the fixture is unowned, the owner (or `MANAGE`) once
  it is owned (§6.3).
- **While it is off**, the fixture ignores open adverts. An unowned fixture with open mode
  off becomes owned only through presence.
- A fixture in a mesh never discovers (#721), whatever the setting.

The app flow is in §9.7.

### 3.4 Migration of existing fixtures

| Existing state | After the firmware update | Saved state |
| --- | --- | --- |
| Standalone (no mesh) | Unowned solo mesh at the first boot after the update. It behaves as today: anyone on the LAN may control it (D2). The OTA reboot is a software reset, so no ownership window opens by itself; becoming the owner is the presence flow (§3.3, §9.7). Open mode is on (D-677), so it joins an open mesh it hears until someone turns that off; the app's note after upgrading says so (§9.7) | Untouched: effects, keypoints, maps, Wi-Fi credentials, schedules, kiosk config, certificates. These are per-device files, not mesh state |
| Already in a mesh | Unchanged: same mesh id, keys, roster and groups. Open mode is on (D-677) but does nothing while it is in a mesh | Untouched |
| A dev mesh (no admin key) | Stays as is; shown as "unowned". Ownership needs presence, as for standalone fixtures | Untouched |
| Kiosk on | Unchanged. The kiosk gate still runs first (§6.6) | Untouched |

- **No re-provisioning.** Wi-Fi, certificates and device pins stay. A fixture moves into a
  bigger mesh the way it does today (leave with the provisioner token, then join), and only
  its claim and cue are dropped. The effect keeps running.
- **Merging two owned solo meshes**: "Add to <mesh>" on a fixture this phone owns. A
  fixture someone else owns asks for that owner's share link first (existing flow).
- **Adding an unowned fixture to a mesh** gives it an owner, so it goes through the same
  presence step (§3.3). Several fixtures on one circuit can share one power-cycle: the
  flow lists every `ownable` fixture in reach and takes them one by one.
- **The app nudges once, never nags.** After the update, a standalone fixture's card shows
  "Nobody owns Coil · Become the owner ›" until someone owns it or the user hides the
  hint. Separately, the open-mode note after upgrading (D-677, §9.7) is shown once.

## 4. Identities and rights

### 4.1 Principals

A **principal** is a P-256 key the mesh knows. Its id is the existing 8-byte `KeyHash`.

| Principal | Key | How it gets access | Rights (§4.2) |
| --- | --- | --- | --- |
| **Owner (admin)** | the admin key, derived from the admin secret | taking ownership of an unowned fixture with the presence step (§3.3); creating a mesh from an owned fixture; a "Full admin" share | all |
| **Manager** (today's delegate) | its own key + `Delegation` | "Access you can take back" share | `CONTROL \| MANAGE` (`FORCE` optional) |
| **Controller** (new) | its own key + `Delegation` | new share kind "Can control" | `CONTROL` |
| **Bridge / host player** | its own delegate key (#705) | "Add bridge to mesh" (#709) | `CONTROL \| MULTIPLEX`, plus `FORCE` when the owner turns on "Agents may force-drop claims" for that bridge (§10.3) |
| **Anonymous** | none | any LAN or BLE client that does not unlock; old apps; scripts | read; control unclaimed fixtures unless the owner turned on "Members only" or a lockout is active (D2) |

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
| 2 | `FORCE` | force-drop other principals' claims. Never lockout: lockout is admin-only. On the bridge's certificate it mirrors the bridge setting of §10.3 |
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
| **Anonymous on the LAN** | none | read-only, plus control of unclaimed fixtures unless "Members only" or a lockout is on (D2) |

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
  polls don't reset the 15 s idle clock (postmortem fix 2, step 0b).
- **Takeover stays, and costs nothing.** Claims live in the fixtures, not in the gateway
  connection. A client that loses its slot reconnects through another gateway and keeps its
  claims within their lease. It does not re-dial the gateway it lost for 60 s, which
  prevents the ping-pong in RC2.
- **Refused means busy.** `ECONNREFUSED` is reported as "busy with <name>" and is never a
  reason to sweep the LAN (postmortem fix 1, step 0a).
- **Sweeps don't evict.** Discovery skips known lamps and otherwise uses mDNS only, so a
  probe's bare SYN never takes a lamp's slot (postmortem fix 5, step 0e).
- **The bridge yields.** Step 0c releases idle lamp sessions now; later it holds no
  per-lamp sessions at all (§10.1).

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
  holder:   KeyHash  (8)     // principal; ANON for an anonymous claim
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
| `acquire{hard, lease_s, label, scope}` | principals with `CONTROL`; ANON unless "Members only" is on | granted if free, already the holder's, or soft-held by someone else (a **steal**); refused if hard-held by another or locked out | `granted` / `refused{holder, hard, left_s}` |
| `renew` | holder | pushes the deadline out. Sent as one broadcast to "all"; members it doesn't concern ignore it. Re-acquires if the fixture rebooted and is free | — |
| `release{resume_schedule?}` | holder | clears the claim; nothing else changes. With `resume_schedule`, the fixture also crossfades to its current schedule rule's look, with no cut (§6.3, D-672) | — |
| `steal` (an `acquire` over a soft claim) | as acquire | the old holder loses it | old holder: `claim_event{lost, stolen_by}` |
| `force_drop{fixtures, holder?}` | admin; principals with `FORCE` (a manager given it; the bridge when §10.3 allows) | clears the claim, hard or soft | `claim_event{lost, forced_by}` |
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
| **Show control** | `submit_effect` with activate, `set_effect`, `set_uniforms`, `set_crossfade`, `blend_keypoints`, keypoint recall, `set_brightness`, `set_power`, `set_fx_state`, `set_texture`, cue ops | allowed: `CONTROL`, or ANON unless "Members only" is on | allowed | refused `claimed{holder, hard, left_s}` | refused `locked_out` |
| **Output takeovers** | mapping capture, `fx_debug_*` pause/step, video stream | needs a claim (one is taken implicitly, hard, for the session) | allowed | refused | refused |
| **Library writes** that don't change the output | `save_keypoint`, `delete_keypoint`, stored-effect writes | `CONTROL` | allowed | allowed | refused |
| **Configuration** | names, maps, pose, Wi-Fi policy, OTA, schedules, colour correction, fps, transitions, kiosk | by role, as today (owner/`MANAGE`, the provisioner token, or anyone on an unowned fixture). Not claim-gated | | | owner only |
| **Reads** | `get_*`, `list_*`, status | always | | | always |
| **Physical inputs** | the lid touch sensor | always: someone at the lamp wins | | | always |

- **Schedules don't run under any claim** (D7). While a fixture is claimed, soft or hard,
  its schedule rules are skipped. This replaces `SetSchedule.hold_s`: any claim *is* the
  hold, and the bridge no longer renews a separate hold.
  - **Resuming (D-672).** When the claim ends, nothing changes: the schedule takes over
    at its **next** scheduled change. It doesn't replay the change it missed, because a
    claim ending must not change a pixel (§6.7). The releaser can instead pick **Go back
    to the schedule now** (`release{resume_schedule}`, §9.3): the fixture then crossfades
    from the current look to the current rule's look, so there is no blip.
  - **Lockout alone doesn't pause schedules.** A lockout drops claims; if the admin holds
    none, schedules run.
  - **Touching a control pauses the schedule too.** With D4, touching a free fixture takes
    a silent soft claim, so its schedule pauses until that claim ends. To keep this from
    pausing schedules for hours because an app was left open, the app drops its
    **touch-taken** (silent soft) claims when it goes to the background, and after 15 min
    with no control touched on that fixture (D-671). Claims taken through **Take control**
    are unaffected: they last until released or until their lease runs out. A touch-taken
    claim also lapses 60 s after the app stops renewing (D5).
  - **It is visible.** The claim status carries a `schedule paused` flag (§8.4); the app
    reads the next change from the fixture's schedule when it shows it. The tile, the
    fixture sheet and the touch toast say "Schedule paused while <holder> controls it ·
    resumes at 22:00" (§9.2, §9.3).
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
- an armed cue whose holder lost the claim stays loaded on its deck and becomes unowned,
  and so does the rest of the fixture's cue queue (§7.2). The next holder can fire,
  reorder or cancel them. A fade in progress runs to its end;
- a paused schedule stays paused until its next scheduled change (§6.3). Only an explicit
  **Go back to the schedule now** on release resumes it early, and that crossfades (D-672);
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
Cue {               // 20 B per entry
  id:     u32       // holder-chosen, unique per holder
  order:  u32       // queue position key (below); default = id
  holder: KeyHash prefix (4) + sub
  effect: blob hash prefix (4)
  state:  Queued | Loading | Armed | Fading | Done
  deck:   u8        // the idle deck it loaded (head only)
}
```

- **Prepare** (`cue.prepare{id, order?, deck?, effect, uniforms?}` to targets): the effect
  goes out as an M6 share with `hold` (no apply). Each target puts the cue in its **queue**
  (below). The cue at the head of the queue is loaded onto the fixture's **idle** deck, so
  the live deck is never touched, and answers `armed` once loaded. A cue further back
  answers `queued{position}`. The targets must be claimed by the cue's holder; the app
  takes soft claims on unclaimed targets as part of the flow.
- **Fire, timed** (`cue.go{id, at_ms, duration_ms, curve, to}`): each fixture whose
  **head** cue is `id` and armed ramps `x` from where it is to `to` (default: the cued
  deck's side) over `duration_ms`, starting at `at_ms` on the show clock. The ramp runs
  inside the fixture (new firmware: start, end, duration and curve; ~20 B in the player).
  One small command does the whole fade, so every member moves on the same frame, with no
  stream to keep up.
- **Fire, manual** (a fader or MIDI): `set_crossfade{position, cue}` over the live channel
  (latest-wins, [live-control.md](live-control.md)). Only fixtures whose head cue is `cue`
  follow it.
- **Done.** When `x` reaches the cued deck's side, the cued deck becomes live, the old live
  deck is parked as the rollback target, and the cue leaves the queue. This matches the
  bridge's existing `cueDeck` / `liveCrossfade` semantics. Then the next cue in the queue
  (if any) starts loading onto the now-idle deck (§7.2a).
- **Cancel** (`cue.cancel{id}`): the cue leaves every queue it is in. If it was the head
  and a fade is in progress, the fade stops where it is; there is no jump.

Disjoint cues coexist: One performer cues B on fixtures 1–3 while another cues A on fixture 4. Each
crossfader moves only its own cue's fixtures. That is the owner's "only those go".

### 7.2a Cue queue (D9)

A fixture can be in more than one cue. Its cues form a **queue**; the next cue loads when
the current one completes.

- **Who can queue.** Only the fixture's claim holder can prepare, reorder or cancel cues
  on it, as for a single cue. So a queue normally holds one holder's cues. After a steal,
  force-drop or expiry, the queue stays and becomes unowned (§6.7); the next holder takes
  it over.
- **Ordering.** A queue is sorted by `order` (ties by cue id), not by arrival. The client
  library gives each new cue an `order` above every cue the holder already has, so a cue
  that spans many fixtures sits in the same relative place on all of them even if prepares
  arrive out of order over the mesh.
- **Only the head is loaded.** A fixture has one idle deck, so only the head cue is
  `Loading`, `Armed` or `Fading`. Cues behind it are `Queued`. Their effect and uniforms are
  staged in flash (`/lfs/cue/<id>.fxb`, deleted when the cue leaves the queue, and wiped
  at boot because cues are RAM state like claims).
- **"Completes" means `Done`**: `x` reached the cued deck's side, by a timed Go or a
  manual fader. When the head is cancelled while `Armed`, the deck parks and the next cue
  loads at once (the idle deck isn't visible, so nothing changes on the lamp). When it is
  cancelled while `Fading`, `x` is left between the decks and no deck is idle: the next cue
  waits as `Queued` until `x` rests on a side again (the holder moves the fader or fires a
  rollback). Loading the next cue never changes a pixel.
- **Rollback.** Loading the next cue overwrites the parked rollback target.
  `rollback_effect` on a fixture whose queue has moved on answers "replaced by the next
  cue" rather than restoring an effect it no longer has.
- **Reorder** (`cue.reorder{id, order}`): changes the cue's `order` on every fixture it is
  in. If that changes an `Armed` head, the fixture parks it (it goes back to `Queued`, its
  effect re-staged) and loads the new head. A `Fading` head can't be displaced: that
  fixture answers `cue_busy` and keeps its order.
- **Go on a queued fixture.** `cue.go{id}` fires only on fixtures where `id` is the head
  and armed. A fixture where `id` is queued behind another cue doesn't jump the queue: it
  answers `waiting{behind: <head cue id>}` in the `MeshResult` and does nothing. To fire it
  there, fire or cancel the cue in front first. The app shows this before Go (§9.4).
- **Limits.** C6: 4 cues per fixture (the head plus 3 staged), at most 16 KB of staged
  effects (littlefs is already tight, #322; the PR measures it). P4 and Pi: 8. A full queue answers `queue_full`.

### 7.3 Visibility

Every fixture reports in its claim status (§8.4): the effect id on each deck (an 8-byte
blob hash prefix), the crossfade position (u8), the blend mode, its head cue (id, state,
holder), how many cues wait behind it and the next one's id, and its claim. The full queue
of one fixture is one `cue.list` read. Every app sees all of this with no extra queries. The app names effects from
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
    ClaimRelease release = 5;     // {resume_schedule?} (§9.3)
    ClaimForceDrop force_drop = 6;  // {holder?}
    MeshLockout lockout = 7;      // {exempt (<= 4 key hashes), until_s?, end}
    CuePrepare cue_prepare = 8;   // {id, order?, deck?, effect_id, uniforms?}; the .fxb goes as an M6 share
    CueGo cue_go = 9;             // {id, at_ms, duration_ms, curve, to}
    CueCancel cue_cancel = 10;    // {id}
    ClaimLogGet log = 11;
    CueReorder cue_reorder = 12;  // {id, order}
    CueListGet cue_list = 13;     // one fixture's whole queue
  }
}

// ServerMessage arm (proposed 73).
message ClaimInfo {
  oneof v {
    ClaimResult result = 1;       // per fixture: granted | refused{holder, hard, left_s} | locked_out
                                  //   | armed | queued{position} | waiting{behind} | queue_full | cue_busy
    ClaimEvent event = 2;         // pushed: lost{expired | stolen_by | forced_by | lockout}
    ClaimLog log = 3;
    MeshClaims table = 4;         // get_mesh{claims}: every member's ClaimStatus, paged
    CueList cues = 5;             // one fixture's queue: [{id, order, holder, effect, state}]
  }
}
```

- `SetCrossfade` gains `uint32 cue = 5`. 0 means today's behaviour: the fixture's own
  crossfade, if the sender may drive it.
- `MeshTargets` gains `uint32 cue = 4`. Members test their own cue id, as they test group
  membership, so one broadcast reaches a cue of any size.
- `Delegation` v2 (§4.2) and `MeshUnlock` carry it.
- `MeshAdmin.provision` and `admit` on an unowned fixture can answer
  `needs_presence{window_open}` (§3.3). The BLE advertisement gains an `ownable` flag.
- Error codes: `claimed`, `locked_out`, `no_claim_right`, `cue_unknown`, `queue_full`,
  `cue_busy`, `needs_presence`.

### 8.2 Checklist for adding the arms (from past breakage)

- Both exhaustive `CMsg` matches in `firmware/player/tests/phone_client_frames.rs`
  (`arm_name` and the reply expectation). Build the full host Rust test set, not a subset.
- `kiosk_ffi.rs` `classify`: claim ops (including cue prepare, reorder and cancel) are
  **Refuse** under kiosk; cue fire is **Play**; `cue_list` is a read.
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
reading the 27-byte status. The cue queue (D9) grows it from the first draft's 38 B to
**43 B**:

| Field | Bytes |
| --- | --- |
| claim gen, lockout gen | 2 + 2 |
| holder prefix, sub, flags, left_s | 4 + 2 + 1 + 2 |
| deck A, deck B effect hash prefix | 4 + 4 |
| crossfade (u8), mode, head cue id, head cue state | 1 + 1 + 4 + 1 |
| **queue: cues behind the head (u8), next cue id** | **1 + 4** (new) |
| slots: wss free, BLE free, slot principals (2 × 4) | 1 + 1 + 8 |
| **total** | **43 B** |

- `flags` (was the `hard` byte): bit 0 hard, bit 1 **schedule paused** by the claim
  (D7), bit 2 owned, bit 3 **ownable** (the power-on window is open, D1). No size change.
- Only the head and the next cue are in the status. That is enough for Stage's tiles and
  for "waits behind Cue 1". The rest of a queue is one `cue_list` read, made when a
  fixture's sheet or a cue's crossfader opens.
- The +5 B per member costs 80 B in a gateway's 16-member cache (§8.5) and stays far below
  the radio frame size.

It is sent on change (debounced to 4 Hz) and every 10 s.

### 8.5 RAM (C6)

| Item | Where | Bytes |
| --- | --- | --- |
| Claim, lockout (exempt 4 × 8), ramp, owner window | player, static | ~120 |
| Cue queue (C6: 4 × 20 B) | player, static | 80 |
| Audit ring | player, static | 192 |
| Member sessions 2 → 4 | mesh block (radio on) | ~450 |
| Second gateway session | heap, only while unlocked | ~600 |
| Claim status cache on a gateway (roster 16 × 43) | mesh block | ~690 |
| **Solo fixture, always** | | **~390** |
| **Meshed C6, steady** | | **~1.5 KB** (+0.6 KB while a second slot is a gateway) |

Staged queued cues live in flash (`/lfs/cue/`, ≤ 16 KB on a C6), not RAM.

For scale: the floor at the 2048-LED max config is 24 KB (`ram-budget.md`), and the mesh
block is 17.7 KB. The new static part should come out of `.bss` slack measured in the PR.
The mesh-block parts follow the mesh's existing heap check (`MESH_ADMIN_NO_MEMORY`).

### 8.6 Compatibility

| Combination | Behaviour |
| --- | --- |
| New app, old firmware | No `claims` in `welcome.features`. The tile shows "Anyone can control this (update to share control)". The app drives it directly as today, and Stage lists it without a claim |
| Old app, new firmware | The old app is anonymous unless it unlocks. It works on unclaimed fixtures unless "Members only" is on, and gets an error (`claimed`) otherwise. An old app holding the admin secret unlocks as the admin, which still needs `force` to override a claim. An old app's "Create a mesh" on an unowned fixture is refused with `needs_presence` unless it happens over BLE in the power-on window; the old app shows it as a generic error, so the release notes say to update the app first |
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
| "Create a mesh" / "Make this phone the owner" on a standalone fixture | The **Become the owner** flow (§9.7), with the presence step |
| — (new) | **Settings ▸ Bridges**: a bridge administration screen per bridge (§9.8) |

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
│ │ +1 queued │ │ ‖ sched   │ │ ‖ sched   │ │           │  │
│ └───────────┘ └───────────┘ └───────────┘ └───────────┘  │
│  ● yours (soft) ◆ hard ○ free ◂ cued ‖ schedule paused   │
│                                                          │
│ Who's in control                                         │
│  ● You · soft · Coil, Spudnik                         ›  │
│  ◆ Stage iPad · hard · Kish · 3 h 52 m left           ›  │
│                                                          │
│ Cues                                                     │
│  Cue 1 · You · Aurora → B · Coil, Spudnik · Armed     ›  │
│  Cue 2 · You · Storm · Coil · waits behind Cue 1      ›  │
│  Reorder cues                                         ›  │
│                                                          │
│          [ Cue an effect ]        [ History ]            │
└──────────────────────────────────────────────────────────┘
```

- A tile tap opens that fixture's sheet: what it runs, who holds it, its cue queue, and
  the uniforms when it is yours.
- **Schedule paused** (D7): a claimed fixture that has a schedule shows "‖ sched" on its
  tile. Its sheet says "Schedule paused while Stage iPad controls it · resumes at 22:00
  (Night ember)". When the claim ends, the marker goes away and the sheet shows "Schedule
  resumes at 22:00", until that change runs.
- **Cues** rows open the crossfader for that cue (§9.4). A tile with cues waiting behind its
  head shows "+N queued"; a cue row that is not at the head of every fixture's queue says
  which fixtures it waits on.
- Colour and shape both mark the claim kind; the legend is always visible. Phone: a 2-column
  grid. Desktop: 4–6 columns with "Who's in control" in a side column.

### 9.3 Taking control (dedicated flow, one decision per screen)

1. **Select** fixtures on Stage (tap tiles; "All free" and room chips).
2. **Take control** sheet:
   - free fixtures are listed as "will be yours";
   - soft-held ones as "will be taken from Stage iPad";
   - hard-held ones as "can't: held by Stage iPad until 22:10", greyed out, with nothing to tap.
   Fixtures with a schedule add one line: "its schedule pauses while you control it
   (next change 22:00)".
3. **How**: *Shared* (soft: others can take over; the default) or *Exclusive* (hard).
4. **If this phone goes quiet** (exclusive only): keep control for 15 min, 1 h, 4 h or
   12 h (D5). Shared control always lapses 60 s after the phone goes quiet. One choice per
   screen.
5. **Done**: Stage, with the tiles now marked as yours.

**Touching a control on a free fixture** takes a soft claim silently and shows a toast
("You're now controlling Coil", plus "· its schedule is paused" when it has one). Touching
one that is soft-held by someone else opens step 2 for that fixture, so a takeover is never
silent. The app drops these touch-taken claims when it goes to the background, and after
15 min with no control touched on that fixture (D-671, §6.3). Claims taken through this
Take control flow are not dropped that way.

**Releasing** changes nothing on the fixture (D-672): the look stays, and the schedule
takes over at its next scheduled change. When the fixture has a paused schedule, the
release sheet says so ("Keeps this look · the schedule takes over at 22:00") and offers a
second full-width row, **Go back to the schedule now**. That sends
`release{resume_schedule}`, and the fixture crossfades to the current rule's look (no
blip).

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

- Step 3 shows per-fixture loading progress (loading → armed). A fixture that already has
  a cue shows "queued behind Cue 1: loads when Cue 1 finishes" instead (D9). Step 4 appears
  once every fixture is armed or queued, or after "Continue with N armed".
- The crossfader moves only the fixtures where this cue is at the head. When some wait
  behind another cue, a line above Go says "Go moves 2 fixtures · Coil waits behind Cue 1".
  **Go** runs the timed fade (§7.2), with the duration and curve in one dropdown. Fader, Go
  and Cancel each get a full-width row.
- **Reorder cues** (from Stage) is its own screen: one list of your cues with drag
  handles, in queue order. Moving a cue changes its place on every fixture it is in. A cue
  that is fading can't be moved, and its row says so.
- **Cancel cue** removes it from every fixture's queue. The next cue on each fixture loads
  by itself; the screen says so ("Storm will load on Coil").
- MIDI maps to "the open cue's crossfader" and "Go", as Show Mode's bindings do today.

### 9.5 Admin: Mesh ▸ Control & access

```text
┌ Control & access ───────────────────────────────┐
│ Stage iPad · Exclusive · Kish · 3 h 52 m     ›  │
│ Bridge · agent · Shared · Tegani             ›  │
│ ─────────────────────────────────────────────   │
│ People with access                           ›  │
│ Who can control free fixtures                ›  │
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
- **Who can control free fixtures** (D2) is one choice on its own screen: *Anyone on the
  network* (the default) or *Members only* (people with access and the bridge).
- Agents can only force-drop through a bridge whose setting allows it (§9.8). The admin's
  own force-drop and lockout here never depend on that setting.

### 9.6 Connection pill and gateway sheet

- The pill names the gateway: "via Bridge · relay 95 ms", "via Coil (Wi-Fi)",
  "via Coil (Bluetooth)".
- Tapping it opens the gateways: each fixture's free slots and who holds the others. "Use
  this one" switches. "All busy" shows the §5.2 step 5 sheet.

### 9.7 Becoming the owner (dedicated flow, D1)

It starts from the fixture card's hint ("Nobody owns Coil · Become the owner ›"), from
Device ▸ Ownership, or from Mesh ▸ Add fixture when the fixture is unowned. One step per
screen:

1. **What it takes.** Owning lets you lock others out and share access. You need to be
   near the fixture, with Bluetooth on, and able to switch its power off and on. If this
   browser has no Web Bluetooth, the flow says so here and stops, naming a browser that
   has it.
2. **Which fixtures** (skipped when started from one fixture): unowned fixtures this phone
   knows, with "You set this up" where it holds the provisioner token. Fixtures on one
   circuit can be done together.
3. **Switch it off and on.** "Switch Coil off, then on again." The app waits for the
   fixture's status over Wi-Fi to come back with the `ownable` flag (it rejoins in a few
   seconds) and moves on by itself. If it doesn't see it, "It's back on" moves on anyway.
4. **Connect.** "Coil is ready · 4:12 left to connect". One full-width button, **Connect
   over Bluetooth**. It has to be a tap: Chrome only opens the Bluetooth chooser on a user
   gesture. The chooser is filtered to that fixture.
5. **Confirm.** "Make this phone the owner of Coil". One button. With several fixtures,
   steps 4 and 5 repeat for each ("2 of 3").
6. **Open mode** (only when it is on, D-673). "Coil still joins open meshes by itself.
   Turn that off now that you own it?" *Turn off open mode* (recommended) or *Keep it
   on*. With several fixtures, one answer covers all of them.
7. **Done.** "You own Coil." Below it, links to Control & access and to sharing.

If the window closes before step 5, the flow goes back to step 3 ("The window closed.
Switch Coil off and on again"). An owned fixture never shows this flow; its Ownership row
offers **Release ownership** (owner only) instead.

**New fixtures.** The setup flow (Wi-Fi over BLE) ends with one more screen: "Become the
owner of Coil?" with *Own it* (recommended) and *Not now*. Setup happens right after the
first power-on in the same BLE session, so no power-cycle is needed (§3.3). *Own it* is
followed by the open-mode step (6 above).

**Fixtures that joined an open mesh** (D-673) are owned through that mesh. Their Device ▸
Ownership row shows "Joined <mesh> in open mode · Turn off open mode ›" to the mesh owner
until it is off.

**Note after upgrading (D-677).** The over-the-air update to the step 1 firmware turns
open mode on for every fixture (§3.3). The first time the app sees fixtures on that
firmware with open mode on (the status reports the setting), it shows a note, once per
fixture and never again after it is answered. With several fixtures upgraded together, one
note covers them all. It is its own sheet, one decision, not a toast:

- "Open mode is on for Coil, Desk and 2 more. While it's on, a fixture nobody owns joins
  any open mesh it hears. Turn it off if you don't want your fixtures joining meshes."
- One full-width button, **Turn off open mode** (for every fixture listed that this phone
  may change: anyone for an unowned fixture, the owner or `MANAGE` otherwise, §3.3), and
  below it a text link *Keep it on*. Fixtures this phone may not change are listed as "ask
  <owner> to turn it off".
- It is shown after the app's own update flow finishes, or on the next launch that sees an
  upgraded fixture if the update happened elsewhere (another phone, the agent). Device ▸
  Ownership keeps the per-fixture switch for later changes.

### 9.8 Bridge administration: Settings ▸ Bridges (D10)

A new **Bridges** row in Settings lists the bridges this app is paired with. Each opens a
dedicated screen:

```text
┌ Bridge · Living room Pi ────────────────────────┐
│ Online · LAN · version 1.18                  ›  │
│ Meshes it serves · 2                         ›  │
│ Connected clients · 3                        ›  │
│ ─────────────────────────────────────────────   │
│ Agent permissions                            ›  │
└─────────────────────────────────────────────────┘
```

- **Meshes it serves**: per mesh, the bridge certificate's rights and expiry, and whether
  this phone owns that mesh.
- **Connected clients**: the bridge's live sub-clients and MCP sessions (label, since
  when, what they hold). Read-only.
- **Agent permissions** is its own screen with one setting: **Agents may force-drop
  claims**, off by default. The text under it: "Lets AI agents and scripts using this
  bridge end someone else's control of a fixture. The effect keeps running. Locking
  everyone out stays in this app."
- **Turning it on** is a short flow:
  1. what it allows (above);
  2. the meshes it applies to: "Living room: you own it, will be updated"; "Studio: needs
     its owner to allow it" (that mesh keeps refusing agent force-drops);
  3. progress, mesh by mesh, while the app re-issues the bridge's certificate with
     `FORCE` (§10.3).
- **Turning it off** takes effect at once on the bridge. The app then re-issues the
  certificates without `FORCE` and revokes the old ones.

### 9.9 Checks when built

Screenshots of Stage, both claim and cue flows, the reorder screen, the admin section, the
ownership flow, the bridge screens and the busy sheet: phone and desktop, light and dark,
through the Playwright screenshot tool. No row holds more than one primary button.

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
  call. Step 0d ships this before the rest (§12).

### 10.2 Tools

| Tool | Change |
| --- | --- |
| `list_claims` (new, read) | per player: holder, kind, time left, schedule paused, the cue queue (head and waiting), both decks, crossfade |
| `claim` (new) | `players, exclusive?, minutes?, take_over?` → per-player result. Taking over a soft claim needs `take_over: true`; a hard claim is refused with the holder's name. `minutes` for exclusive: 15, 60, 240 or up to 720 |
| `release` (new) | `players?, resume_schedule?` (default: all of this session's; keep the look) |
| `force_release` (new) | `players, reason?`. Only when the bridge allows it (§10.3); otherwise refused with "this bridge doesn't allow agents to end other people's control" |
| `cue_effect` (new) | `players, effect_id \| source \| library_id, uniforms?` → cue id; per player `armed` or `queued{behind}` |
| `go` (new) | `cue, seconds, curve, at?` → per player `fading` or `waiting{behind}` |
| `cancel_cue`, `reorder_cues` (new) | cancel one cue; set the order of this session's cues |
| `crossfade_to` | Now `cue_effect` + `go` on its players, keeping its signature. It soft-claims free players itself, and fails clearly on held ones. It refuses players whose queue isn't empty rather than queue behind someone's cue |
| `rollback_effect`, `list_decks` | Unchanged semantics; served from the claim status. Rollback after the queue moved on answers "replaced by the next cue" |
| every write tool | soft-claims free players itself; refused on players held by others, naming the holder. The tool result says when a player's schedule is now paused |

There is no lockout tool over MCP; lockout stays in the app (D10).

### 10.3 Agent force-drop (D10)

Agents may force-drop claims, but only with **both** of these (the owner confirmed both
are required, D-675):

1. **The bridge setting** "Agents may force-drop claims" is on (§9.8). It lives in the
   bridge's config and only an app paired with that bridge can change it. The bridge
   checks it before offering `force_release` to an MCP session.
2. **The bridge's certificate in that mesh carries `FORCE`** (§4.2). Fixtures enforce
   this; the bridge setting alone grants nothing. Turning the setting on makes the app
   re-issue the bridge's `Delegation` v2 with `FORCE` for every mesh this phone owns (the
   #709 certification path). A mesh you don't own keeps refusing until its owner grants
   `FORCE` to that bridge, whatever the bridge setting says.

- **Turning it off** stops the bridge at once, then the app re-issues the certificates
  without `FORCE` and revokes the old ones, so a stale certificate can't be replayed.
- **Only MCP sessions** use the bridge's `FORCE`. Live app sub-clients never get it through
  the bridge. An admin using the bridge as gateway force-drops with their own admin-signed
  command, which the bridge forwards and doesn't need `FORCE` for (to confirm in step 15).
- **Audit.** The fixture's ring records the bridge as actor and the sub-client's label
  ("agent"); the bridge's journal records which MCP session and the `reason`. The holder
  sees "Control ended by Bridge · agent".
- **Lockout is never available to agents**, whatever the setting.

## 11. Testing

| Level | What |
| --- | --- |
| Rust host | The claim core: the conflict table, leases on a fake monotonic clock, steal, force, lockout persistence and generations, gate per arm class, no output change at any transition (frame-equality test). Schedules skipped under soft and hard claims, resuming at the next change with no output change, and `resume_schedule` crossfading to the rule's look with no discontinuity (D-672). The open-mode setting: on after a factory flash and after an OTA from firmware without the setting (a missing setting reads as on, D-677), persisted across mesh join/leave, gating discovery (D-673). The owner window: only a power-on reset opens it (a table over every reset reason), BLE only, expiry, ignored when owned. The cue state machine, the in-firmware ramp curve, and the queue: `order` sorting under every arrival permutation, `Done` loading the next cue with no output change, cancel while armed and while fading, reorder, Go on a non-head (`waiting`), `queue_full`, staged files wiped at boot |
| meshsim | Two gateways and two clients racing for overlapping sets (with and without `allOrNothing`), a partition plus a steal on one side, a lockout during a partition, then healing. Gateway failover keeping claims. A 64-member cue going on one frame. Two cues prepared out of order across 16 members ending in the same queue order everywhere. An unowned fixture with open mode on joining an open mesh (#721) at any time, outside its power-on window too; with open mode off, never joining; an owned or meshed fixture never joining (D-673) |
| TS | Gateway selection, the claim cache from status, the Stage model, flows (DOM tests) including the ownership flow, the queue and reorder screens and the bridge screens, touch-taken claims dropped on background and after 15 min idle on that fixture while Take control claims are kept (D-671), the release sheet's "Go back to the schedule now" row, the ownership flow's open-mode step, the open-mode note after upgrading (shown once per upgraded fixture with open mode on, one sheet for several fixtures, *Turn off open mode* only for fixtures this phone may change, never again once answered; D-677), the agent tools against a fake mesh (`force_release` refused unless both the setting and `FORCE` allow it) |
| HITL `claims_netstack` | One C6: a phone over wss and a second client over BLE. Acquire, steal, hard refuse, expiry, lockout across a reboot, a schedule paused by a soft claim and resuming at its next change; a release with `resume_schedule` crossfading to the rule. **Gate: no late frames and no output change at any claim transition**, plus the DUT serial log on failure |
| HITL `owner_presence` | One C6, power-cycled by the rig: BLE provision inside the 5 min window succeeds, and is refused after it; after a software reset, or over wss, it is refused with `needs_presence`. The rig needs per-port USB power control for a real power-on reset; if a rig lacks it, that is a hitl-reserve feature first. The phone part runs on the amd-rig real-phone unit, where `android_ble_provision.py` taps "Connect over Bluetooth" (Chrome's gesture rule) |
| HITL `claims_mesh` | Three C6s; client 1 on a (wss), client 2 on b (BLE). Cue on {a, b}, Go: c unchanged; a and b on the same grid frame (spread < 2 ms); a force-drop mid-fade with the fade finishing; failover from a to c keeping the claims. Queue: cue 1 on {a, b}, cue 2 on {a, c}; Go 2 moves c only (a `waiting`); Go 1, then cue 2 loads on a with no output change, and Go 2 moves a |
| HITL `bridge_claims` | The bridge plus two live sub-clients and an MCP session, one gateway session: no slot refusals on the other lamps (the postmortem regression). Agent `force_release` refused with the setting off, refused with the setting on but no `FORCE` in that mesh's certificate, and works with both (D-675) |

## 12. Phased plan

Each step ships alone and keeps today's behaviour for anything that doesn't advertise the
new feature. Sizes: S < 300 lines, M 300–1000, L > 1000.

**Step 0: the Dec 5 postmortem fixes.** Exactly the five the owner chose. They don't depend
on anything below and ship first, in any order.

| # | PR | Size | Tests |
| --- | --- | --- | --- |
| 0a | **Agent: refused = busy.** `ECONNREFUSED` means "busy with another client": retry over ~5 s, never sweep or hunt on a refusal, and say who is busy (fix 1) | S | agent unit |
| 0b | **Firmware: heartbeats don't count as activity.** `time_sync_ping` and other keep-alives don't reset the 15 s idle clock, so idle sessions hand over as #444 intended (fix 2) | S | host + HITL takeover |
| 0c | **Bridge: yield idle lamps.** Release lamp sessions with no live-control traffic even while an app is attached; never auto-reconnect a lamp lost to another client; show who holds each lamp (fix 3) | S–M | `live_e2e_test` |
| 0d | **Agent: per-lamp deadlines and confirmed `set_uniforms`.** Per-lamp deadlines in `prepareSchedule` and `each`, with the rest reported as missed; `set_uniforms` waits for the live channel's existing ack (fixes 6, 7) | S | agent unit |
| 0e | **Sweeps don't evict.** Discovery skips lamps it already knows and otherwise uses mDNS only, so a sweep's bare TCP probe never takes a lamp's slot (fix 5) | S | agent unit; HITL takeover |

Not in step 0, by the owner's choice: the C6 second or show-priority session (fix 4). The
many-gateways work (step 7) covers the multi-client need instead.

| # | PR | Depends on | Size | Tests |
| --- | --- | --- | --- | --- |
| 1 | **Solo mesh + owner window (firmware)**: the logical layer without the radio; auto-create an unowned solo mesh at boot; the radio comes up on the second member and goes down after the last one leaves. The power-on owner window, the BLE-only `needs_presence` gate on `provision` and `admit`, the `ownable` advert flag. The per-fixture open-mode setting (on after flashing and after the OTA, a missing setting reads as on; D-673, D-677) gating open-mode discovery (#721) at any time, reported in status. Release notes: "Update the app first" (D-674) and "open mode is on after this update; the app shows how to turn it off" (D-677) | — | M | host; HITL: OTA a standalone fixture, check that nothing is lost, maps/keypoints are kept and open mode reads on; HITL `owner_presence` (firmware part) |
| 2 | **App: one control path.** Everything goes through `mesh_send`, solo included; remove the whole-mesh switch and the `NO_MEMBERS` fallback | 1 | M | TS; HITL on a solo fixture |
| 3 | **App: Become the owner.** The presence flow (§9.7) with its open-mode step, the open-mode note after upgrading (D-677), the setup flow's last step, the card hint for migrated fixtures, Release ownership, Mesh ▸ Add fixture for unowned fixtures | 1, 2 | M | TS; screenshots; HITL `owner_presence` (phone part, amd-rig) |
| 4 | **Rights**: `Delegation` v2, Controller share kind, the session principal visible to the player core | — | M | host, TS |
| 5 | **Claim core (firmware)**: record, gate, lease, soft/hard, force, audit ring; direct and solo paths. Schedules skipped under any claim (replaces `hold_s`), `release{resume_schedule}` as a crossfade (D-672), the `schedule paused` flag | 1, 4 | M | host; HITL `claims_netstack` (wss + BLE) |
| 6 | **Claims over the mesh**: relay allow-list, claim status `0x25` (43 B with the queue fields reserved), `ClaimEvent`, renew to all | 5 | M | meshsim races and partitions; HITL `claims_mesh` (claims part) |
| 7 | **Many gateways**: a gateway session per slot, member `SESSIONS` 4 (C6) / 8 (P4, Pi), `slots_free` in status, refuse rather than evict | 6 | M | meshsim; HITL: two gateways at once |
| 8 | **Lockout**, and the owner's "Members only" policy | 6 | S–M | host; HITL across a reboot |
| 9 | **Cues + the in-firmware crossfade ramp**, `MeshTargets.cue`, `SetCrossfade.cue`, deck fields in the claim status (one cue per fixture at this step) | 6 | M | host; HITL `claims_mesh` (cue part, same frame) |
| 10 | **Cue queue (firmware)**: per-fixture queue sorted by `order`, flash staging, load-on-`Done`, `cue_reorder`, `cue_list`, `waiting` on Go, the queue fields in the status | 9 | M | host; meshsim ordering; HITL `claims_mesh` (queue part) |
| 11 | **App: Stage, read-only** (who controls what, schedule paused, decks, faders, queues, history) and the gateway pill and sheet | 6 (9, 10 for decks and queues) | M | TS; screenshots |
| 12 | **App: take control + cue flows**, dropping touch-taken claims (D-671), release with "Go back to the schedule now" (D-672), crossfader on a cue, reorder, MIDI | 10, 11 | L (split UI / model) | TS; screenshots; HITL phone (amd-rig) smoke |
| 13 | **App: Control & access** (force-drop, lockout flow, Members only, "Can control" share) | 8, 11 | M | TS; screenshots |
| 14 | **App: gateway selection and failover** | 7, 11 | M | TS; HITL failover |
| 15 | **Bridge: one session per mesh, sub-clients, Show lock → hard claim, hub mesh route** | 6, 7 | L (split agent / bridge) | `live_e2e_test`; HITL `bridge_claims` |
| 16 | **Bridge administration**: the bridge's `agents.force_drop` setting and its API; the app's Settings ▸ Bridges screens (§9.8); re-issuing the bridge certificate with or without `FORCE`, and revoking the old one | 4, 15 | M | agent unit; TS; screenshots |
| 17 | **MCP claim and cue tools**, `force_release` behind §10.3, `crossfade_to` on cues | 10, 15, 16 | M | agent unit; HITL `bridge_claims` |
| 18 | **Retire** Show Mode's direct path and `bridgeLive.ts` once Stage has parity | 12, 15 | M | screenshots |
| 19 | Later: the host player as a multiplexing gateway; direct integrations with Controller certificates | 7, #720 | M | |

Critical path for "two phones and the bridge each drive their own fixtures in one mesh":
0 → 1 → 5 → 6 → 7 → 11 → 12 → 15. Ownership (3) and the cue queue (10) are off it: two
phones can share unowned fixtures, and a single cue per fixture works before the queue.

## 13. Open PRs: fold, keep, supersede

None should be closed for this work.

| PR | What | Recommendation |
| --- | --- | --- |
| #721 open mode | any unmeshed fixture joins an open mesh as a full member | **Keep, land first.** With solo meshes, "not in a mesh" means "unowned solo". Discovery treats an unowned solo mesh (no admin key, one member) as joinable **while the fixture's open-mode setting is on** (D-673, §3.3). It is on after flashing and after the over-the-air update (D-677); the owner turns it off after trust on first use. That setting goes into step 1. Joiners obey the mesh's claims |
| #720 host player via a gateway's IP leg | | **Keep.** Step 19 builds the multiplexing gateway on it |
| #653 P4 as gateway | | **Keep, land before step 7.** P4 lamps are two-slot gateways |
| #678 mesh wall clock + group schedules | | **Keep.** Step 5 replaces `hold_s` with "any claim holds schedules" (D7). Cue `at_ms` can come from it |
| #544, #550, #551, #552, #553 (tree, TESLA, apply-then-verify, quarantine) | large-mesh live authentication | **Keep, independent.** Cue faders above 24 members use their live path. Claims don't depend on them |
| #709 "Add bridge to mesh" | admits the bridge and certifies its delegate key | **Keep, land.** Step 4 adds `MULTIPLEX` to the bridge's certificate, and step 16 adds or removes `FORCE` through the same path |
| #705 / #752 (merged): bridge in the mesh; Live via bridge | | **Superseded** in steps 15 and 18 (the `syncHolds` per-lamp sessions; `bridgeLive.ts`) |

## 14. Decisions (2026-12-07)

The owner's answers to desk items D-656..D-669. ★ marks an answer that differs from the
first draft's recommendation.

| # | Decision | Choice | Consequence |
| --- | --- | --- | --- |
| Step 0 | Postmortem fixes first | Refused = busy; heartbeats aren't activity; bridge yields idle lamps; per-lamp deadlines + confirmed `set_uniforms`; ★ sweeps don't evict. No C6 second/show session | Step 0 is 0a–0e (§12) |
| D1 | Who owns a standalone fixture after the update | ★ Physical presence: Bluetooth in reach plus a power-cycle window | Power-on owner window and BLE-only provision in firmware (§3.3); dedicated ownership flow (§9.7); open-mode joins governed by the per-fixture setting (D-673) |
| D2 | May anonymous clients control unclaimed fixtures | Yes, unless Members only or a lockout is on | Old apps and scripts keep working on free fixtures (§6.3, §8.6) |
| D3 | How a soft claim is taken over | Explicit claim only | Takeover sheet in the app, `take_over` for agents (§9.3, §10.2) |
| D4 | Touching a control on a free fixture | Silent soft claim + toast | Also pauses that fixture's schedule; the app releases implicit claims on background or after 15 min idle (§6.3) |
| D5 | Lease | Soft 60 s; hard 15 min / 1 h / 4 h / up to 12 h, chosen by the holder | "If this phone goes quiet" step in the take-control flow (§9.3) |
| D6 | Lockout lifetime | Persisted; ends by the admin or an optional end time | `mesh.bin` write; survives reboots (§6.5) |
| D7 | Schedules while claimed | ★ Never under any claim, soft or hard | Any claim replaces `hold_s`; resumes at the next change; "schedule paused" flag and UI (§6.3, §8.4, §9.2) |
| D8 | Sessions per member | 4 on C6, 8 on P4/Pi | +~0.45 KB per meshed C6 (§5.4) |
| D9 | More than one cue per fixture | ★ Queue cues | Per-fixture queue sorted by `order`, loads on `Done`, flash-staged; status 38 → 43 B (§7.2a, §8.4) |
| D10 | Agents and admin actions | ★ Agents may force-drop if the bridge allows; lockout app-only | Bridge setting (default off) + `FORCE` in the bridge certificate; Settings ▸ Bridges screen (§9.8, §10.3) |
| D11 | Where claim state is decided | On each fixture | No leader; gateways cache (§5.6) |
| D12 | Show Mode and Live via bridge | Stage replaces both at parity | Step 18 |
| D13 | Custom integrations | Via the bridge now; direct keys later | Step 19 |

### 14.1 Follow-up decisions (2026-12-10)

| # | Decision | Choice | Consequence |
| --- | --- | --- | --- |
| D-671 | When the app lets go of a touch-taken claim | When the app goes to the background, or after 15 min with no control touched on that fixture. Take control claims are unaffected | §6.3, §9.3; TS tests |
| D-672 | What happens when a claim ends | Nothing changes; the schedule takes over at its next scheduled change. The releaser may pick "Go back to the schedule now", which crossfades (no blip) | `release{resume_schedule}` crossfades (§6.2, §6.3, §6.7, §9.3); steps 5 and 12 |
| D-673 | Open-mode joins of an unowned fixture (#721) | Always, while the fixture's open mode is on. Open mode is a per-fixture setting, on by default after flashing; the owner turns it off after trust on first use | §3.3, §9.7 step 6, §13; step 1 |
| D-674 | Length of the owner window | 5 min after a power-on reset; a brand-new fixture stays open until 5 min after Wi-Fi setup. Release notes say "Update the app first" | §3.3, §8.6; step 1 |
| D-675 | What agent force-drop needs | Both the per-bridge setting (Settings ▸ Bridges) and `FORCE` granted to that bridge in the mesh certificate by the mesh owner; meshes you don't own keep refusing | §9.8, §10.3; HITL `bridge_claims` |
| D-677 | Open mode on a fixture updated over the air | ★ On for all, the same as a fresh flash. The app shows a note after upgrading telling the user to turn open mode off if they don't want their fixtures joining meshes | §1, §3.3, §3.4, §9.7 (note after upgrading), §11; steps 1 and 3 |
