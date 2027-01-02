# Mesh discovery and invitations, over Wi-Fi or Bluetooth

> Background for developers. To use this feature, start with [Mesh networking](https://fughilli.github.io/splanc/docs/network/mesh.html).

Status: design + implementation plan (2026-12-20). Builds on [mesh.md](mesh.md),
[M7 membership](mesh-m7.md) and the open-mode discovery of mesh.md §7.3a.

## 1. The owner's requirements

Near-verbatim, 2026-12-20:

> There's no reason that mesh devices need to be on a shared Wi-Fi to be added to a mesh. They
> should be able to discover each other at any time: all the devices in an area should KNOW
> which meshes are present. If I want to join them to a mesh, they should receive an
> invitation direct from the mesh gateway (or from another device already in the mesh), not
> from my phone over a direct socket.

> Wi-Fi and Bluetooth backhaul should look identical for all intents and purposes save for
> their bandwidth difference.

Standing rules that bind this design:

- **The phone→gateway control link never suffers for mesh features** (2026-12-20). Here that
  means no discovery airtime on the gateway, and none on any lamp with an active control
  session.
- Effects keep running: nothing here reboots a lamp or parks its effect.
- Hundreds of thousands of fixtures: every table, beacon and report has a fixed bound.

## 2. Summary

| Question | Answer |
| --- | --- |
| How does a lamp say "I'm here"? | A 5-byte **presence beacon** in the BLE advert every lamp already sends (Improv, every 200 ms). On its current Wi-Fi channel, a lamp in no mesh also sends a plain **presence hello** frame every 5 s. |
| How do lamps on other channels, or with no Wi-Fi, find each other? | **Over BLE.** BLE advertising channels are the same for every lamp whatever its Wi-Fi channel, so BLE is the cross-channel rendezvous. No lamp ever leaves its Wi-Fi channel for discovery. |
| Who listens? | Lamps in no mesh scan BLE at a 3 % duty cycle. Members with no control session and no gateway role scan at 3 % only while someone has the app's Nearby list open (a scan window costs mesh frames: measured, §5.3). Every member hears the on-channel Wi-Fi hellos for free. **The gateway never scans and never goes off-channel.** A lamp with a control session suspends its scanning. |
| How does the app see nearby lamps? | Members keep a bounded **nearby table** and report changes to the gateway on the mesh `STATUS` port. The gateway merges the reports, and `get_mesh` returns them in `MeshState.nearby`. |
| How is a lamp invited? | The phone asks the gateway: `mesh_admin.invite{node, nonce, signed invite}`. The gateway sends it as an admin-session `Invite` command. The member that hears the lamp best (the gateway itself if it hears it on-channel) hands the signed invite to the lamp over Wi-Fi or over a BLE link. The lamp then joins through M7's existing `JoinRequest`/`JoinAccept` exchange: an ECDH-wrapped mesh key, the epoch, the mode, the admin public key and the channel. The phone never talks to the lamp. |
| Why can't a neighbour adopt my lamps? | A lamp in a mesh accepts invites signed only by **its own** mesh's admin key. A lamp in no mesh accepts its first signed invite at any time (owner decision D-911), but every invite names the lamp by node id, by device-key hash, and by a nonce from the lamp's own recent beacon, so it must be the lamp your app listed. A lamp can be set to require a touch or button confirmation instead (§6.4). |
| How do Wi-Fi and BLE look identical? | Both carry **the same Splanc mesh frame bytes**: the 802.11 Public Action frame of mesh.md §4.1, which the IP leg already carries over UDP. A BLE link is one more *leg* under the one `Backhaul` the stack sees, next to the air and the IP leg. Flooding, membership, envelope, signing, sessions, time beacons, effect sharing and log fetch run unchanged over any mix of legs. |
| What is the only difference? | Capacity. Each leg reports its capacity and cost. A BLE leg has a byte budget (about 4 KB/s sustained). Its queue serves control, time, membership and status first, keeps room for them that bulk cannot take, and paces bulk (blob pages) to the budget. Each mesh packet crosses a link once. The gateway's admission refuses textures and live video to members reachable only over BLE (`TOO_SLOW`). A 3 KB effect reaches them in about 1.4 s. |
| What do BLE links look like? | A GATT connection between two lamps. It uses the player transport's existing RX (write) and TX (notify) characteristics, with a flag bit marking mesh frames. The lamp already in the mesh is the central; the lamp it serves is the peripheral. There is one BLE connection per lamp, at a 50 ms interval. The gateway and lamps with control sessions never hold one. |

## 3. What exists today (origin/main 55e4286d4)

- **Joining (M7, §7.3).** Only the phone puts a lamp into a mesh: `mesh_admin.provision{mesh id,
  site secret?, admin key}` over a direct wss or BLE connection to that lamp. With the site
  secret the lamp derives the key itself. Without it, the lamp broadcasts a proof-less
  `JoinRequest`; members forward it to the gateway as `PendingJoin`; the admin taps "Admit";
  the member that heard it wraps the keys with ECDH of the two device keys (`JoinAccept`).
- **Open-mode discovery (§7.3a).** A lamp in no mesh with `MESH DISCOVER on` listens for
  *open* meshes' adverts on its own channel and joins the first one it hears. This is
  same-channel only, and open meshes only.
- **The IP leg (`ip_leg.rs`).** A meshed fixture carries the same action-frame bytes over UDP
  to IP-only members, behind `WithIp` (one `Backhaul` to the stack). A leg that is not the air
  is already a proven pattern.
- **BLE.** Every netstack C6 runs its own heapless BLE host (`firmware/netstack/src/hci.rs`). It
  is a single-connection, legacy, connectable peripheral. It advertises Improv every 200 ms for
  the lamp's whole life, carries the offline player transport (GATT RX/TX, length-prefixed
  frames), and is never torn down. It has **no scanning and no central role**. The advert
  data is 21 of 31 bytes (Flags + the Improv 128-bit UUID).
- **Coex** (`coex_timer_cb`, netstack_transport.cpp). With no central connected, the Wi-Fi
  MAC is forced awake and BLE advertising gets what the coex hardware grants. M3a measured
  the 200 ms advert costing Wi-Fi broadcast delivery 4–8 %. With a connection, BLE gets
  ±7 ms windows around each connection event.

So today a lamp can join only if the phone reaches it directly, or, in open mode, if it
already sits on the mesh's Wi-Fi channel.

## 4. Layering: one mesh over interchangeable links

```text
 app ──wss/BLE──▶ gateway                       (control link: protected, §8)
                     │ mesh_send / mesh_admin / get_mesh
 ┌───────────────────▼─────────────────────────────────────────────────────────┐
 │ splanc_mesh: membership · invites · discovery tables · sessions · time ·    │
 │              ports · effect sharing · device-log fetch (ctrldrop L3)        │
 │ envelope (AES-CCM, replay) · swarm_net flood, dedup, want-ack, pages         │
 ├──────────────── Backhaul (one per stack): the leg set ──────────────────────┤
 │ air: WifiP2p  │  ip: IpLeg (UDP)  │  ble: BleLeg (GATT link)  NEW           │
 │ 802.11 Public │  same frame bytes │  same frame bytes, flagged in the       │
 │ Action frames │  in a datagram    │  player transport's length prefix       │
 ├───────────────┴───────────────────┴──────────────────────────────────────────┤
 │ each leg: mtu · capacity (bytes/s) · cost · links() for the topology        │
 └──────────────────────────────────────────────────────────────────────────────┘
 discovery side channel: BLE presence beacon (adv data) + Wi-Fi presence hello (plain frame)
```

**One frame format on every leg.** A BLE leg carries exactly the bytes a C6 puts on the air
(`ledmapper_netstack::p2p`: the Public Action header, the Splanc CID, kind 1, the envelope),
as the IP leg does. The stack sees one `Backhaul` (`Legs` = air + IP + BLE, generalising
`WithIp`). A broadcast goes on the air and to every live IP and BLE peer. A unicast to a
BLE peer goes over BLE only. Frames from any leg join one receive queue, with
`RxMeta.backhaul` naming the leg. The flood's dedup ring relays a packet at most once per
leg. So everything above the backhaul works unchanged over any mix of links: the envelope,
replay windows, membership, admin sessions, time, scenes, blobs, topology and log fetch.

**Why not GATT-per-message or BLE Mesh's own protocol?** Both would need a second
implementation of everything above the backhaul. Sharing the frame keeps one code path, and
the owner asked for links that are identical apart from bandwidth.

**Capacity and cost per leg.** `Backhaul::leg_caps()` reports per leg:

| Leg | MTU (mesh frame) | Sustained capacity | Latency (one hop) | Cost |
| --- | --- | --- | --- | --- |
| air (802.11, 6 Mb/s unicast, 1 Mb/s bcast) | 250 B | ≫ the mesh's needs | 1–5 ms | 1 |
| ip (LAN UDP) | 250 B | ≫ | 1–10 ms | 1 |
| ble (GATT on PR #1156's transport: DLE, 2M PHY, credit window; 50 ms interval idle) | 250 B, fragmented into ≤ 244 B ATT writes | ~4 KB/s budgeted (#1156 measured 14–25 KB/s raw) | 50–100 ms | 4 |

The BLE leg's queue is prioritised by port class:

1. `TIME`, `MEMBERSHIP`, `FRESHNESS`, admin `CONTROL` and its `REPLY`;
2. `STATUS` and `SCENE`;
3. `BULK` (blob pages, catch-up) and the device-log lane (§12), paced to what is left of
   the budget.

Live uniform streams coalesce: only the newest live frame per origin waits.

**As built** (`ble_leg.rs`; owner: effect sends are fast, control never loses to mesh
traffic):

- **Classes.** A mesh packet's class is the swarm's relay class of its port (high ports and
  acks; normal; `BULK`), a time beacon and discovery are high. Bulk holds at most 2 of the 4
  queue slots, and a higher class takes the newest lower frame's slot, so control and time
  are never dropped for an effect. Drops are counted per class.
- **Pacing.** A token bucket (4 KB/s, 2.4 KB burst) on top of the link's credit window
  (#1156). A lamp holds its own bulk back while its link's bulk share is full
  (`Backhaul::bulk_room`, in `bulk_clear_to_send`), so blob chunks go at the link's pace
  instead of being dropped and asked for again.
- **Once per link.** Each mesh packet (origin, id, attempt) crosses a link at most once: a
  copy that came over the link is never relayed back over it, and one already sent is not
  sent again (the last 24 per link).
- **The link's copy is owed.** The flood lets a member drop its own relay when it hears another
  member relay the packet first. While a member is linked to a lamp it does not hear on Wi-Fi,
  it keeps its relays (`relays_owed`): that lamp hears nobody else. It costs one more short
  broadcast per packet, from that member. (`//pi/hitl/harness:mesh_ble_relay`)
- **Blobs from the parent.** A member that reaches the scene's origin only through its BLE
  link asks its link peer for the blob (one hop) rather than pulling every chunk across the
  mesh; the peer serves it once it holds it.

meshsim (`a_ble_only_lamp_is_listed_invited_and_joins_over_ble`): a 3 KB effect shared while
the gateway sends control every 150 ms. The BLE-only member holds it 1.4 s after the share,
every member applies it on the same show-clock instant 1.6 s after the share, control
during it arrives in ≤ 50 ms, and no time or control frame is dropped (2 bulk frames are,
and asked for again). Before: 279 frames dropped (most of them relays sent back over the
link they came from) and the effect took 7 s.

**Admission at the gateway.** The gateway's topology knows each member's path
(`topo::Link.leg`). It refuses mesh-wide textures and video to members reachable only over a
BLE leg (`MeshResult` per-member status `TOO_SLOW`), and it lets effect blobs through, paced to the leg (above). The app shows "over Bluetooth"
on those members.

**Time sync over BLE (as built).** The air's time beacon does not cross the link: its
two-step stamp is the air completion, and the BLE copy waits 0–50 ms for the next
connection event, so pairing the two gave 37–83 ms of skew in meshsim. Instead, a lamp
whose link peer has no other path sends that peer its own time beacon each period
(`MeshTime::link_beacon`, unicast over the link only). That beacon's completion stamp is the
link's: when the frame goes over the air at the connection event
(`BleTx::departs_us`: the firmware predicts it from the start of the last connection event
that brought data; meshsim knows it). The frame goes to the controller in the same pass, or it
would miss the event its stamp names. The receiver stamps the frame with the start of the
event that brought it, not with the loop pass that took it: a pass is one 12.5 ms frame, a
quarter of the 50 ms interval, so that wait was nearly the same every time and left the two
clocks up to 6 ms apart. The link beacon's `prev` names the previous link beacon, so the
peer pairs stamps with its own RX times as on the air. The link's constant latency
(about 11 ms in meshsim: the frame's bytes at the link rate) cancels in the two-way
exchange. A lamp with one neighbour (a BLE leaf) never has a quorum to correct its clock,
so a *forming* clock now adopts a synced neighbourhood whenever it is measurably apart
(more than twice its error, at least 1 ms), not only beyond the 50 ms step threshold.
meshsim: a BLE-only member stays within 0.4 ms of the gateway. HITL measures it (§13, T5).

**Adaptive TX power per link (owner decision D-906: "It should do this dynamically").**
Some C6 radios were reported to lose 11–16 % of mesh frames at the old fixed power code
0x14 and almost none at 0x12 and below. So the air leg no longer sends at one fixed power. Each Wi-Fi
neighbour has its own small control loop (`splanc_mesh::txpower`, kept in the neighbour
slot, 32 B):

- Its input is every unicast attempt to that neighbour (ACKed or not) plus the
  neighbour's average RSSI.
- It decides once per window of 16 attempts, and moves at most one level per decision
  (or jumps to a level already known to hold the target). It always stays inside
  `[min, max]` (default 0x08..0x14) and starts at 0x12.
- It keeps a delivery estimate per level. A link that holds 90 % of attempts (a frame loss
  of 1e-4 with 4 tries; healthy links measure 95–96 % per attempt at every level) with RSSI room
  (≥ −65 dBm) steps down one level. A link below target moves to the lowest level known to
  hold it. With none known, it probes the next level up, or the next level down when there
  is evidence that more power hurts (at the top, or the level above did worse), or on a
  strong link while its level is within 8 points of the best one known. A losing weak link
  never walks itself out of range.
- A frame given up after every try fails its level at once, and the link goes up: to a level
  known to hold, or to the highest one not known to fail. After about 42 clean attempts it
  comes back in one move, to the lowest level not known to fail. If a level fails again while
  the last failure is remembered, the link first stays up for 32 to 64 windows (64 to 96
  after a third failure): delivery comes before a low level.
- Estimates expire after 32 windows, so a changed link is re-learned. No traffic means no
  decisions.
- Broadcasts go at the highest level any live neighbour uses.
- `MESH SET 17 0` turns it off (every frame at `max`). `MESH SET 4 <code>` sets the
  ceiling and `MESH SET 18 <code>` the floor. MESH INFO's `nb` lines show each link's
  `pwr`, its estimate, and its window and change counts.

**What T7 found on the reported board (rig-2 c6-71226c, 2026-12-20).** Its loss on this
day did not depend on power: 82–86 % of attempts ACKed at 0x0C, 0x10, 0x12 and 0x14 alike.
It was discovery's BLE scan (§5.3): with scanning capped to 0, every level ACKed 95–96 %. The
loop still matters for density and for boards whose loss does depend on power, so it stays;
T7 gates that it leaves the top, settles low and does not cost delivery.

Delivery is not monotonic in power, so a plain "step up while losing" loop would pin the
lossy boards at their worst level. Lower power also cuts interference where lamps are
dense.

Only the mesh's own frames (`ns_mac_send_p2p`) are affected. The station link to the AP,
and so the gateway's link to the phone, keeps the netstack's power: the control-link rule
(§8). BLE legs keep the controller's default power; per-link BLE power is a follow-up if
HITL shows a need.

**Routing.** swarm_net is a flood with dedup, not a routing protocol. "Routing" here means
two things: which legs a frame goes on (all live peers for broadcasts, the peer's leg for
unicasts), and admission by capacity. Leg cost feeds the topology report, which the app's
mesh map draws as dashed lines for BLE.

## 5. Discovery

### 5.1 The presence beacon (BLE advert)

Every lamp already advertises Improv every 200 ms. The beacon uses the 10 free bytes of that
advert's data, so **it adds no advertising event, only 80 µs per channel**:

```text
AD: len 9, type 0xFF (manufacturer specific), company 0xFFFF (test id, as the kiosk marker),
    'P', then 5 bytes:
 0  flags  bit0-1 role (0 none, 1 member, 2 gateway, 3 Pi/bridge)
           bit2   invitable (pairing window open, or a mesh lamp that accepts re-invites)
           bit3   busy (a control session is open: do not link to me)
           bit4   linkable (accepts a BLE mesh link as peripheral; link layout version 1)
           bit5-7 kind (0 C6, 1 P4+C6, 2 Pi, ...)
 1  mesh tag  u16 BE: (mesh_id ^ mesh_id >> 16) & 0xffff, 0 = in no mesh
 3  node id   u16 BE (from the factory MAC, mesh.md §3.3)
```

- The **scan response** keeps the name and the kiosk marker. It gains nothing: the details a
  scanner needs (firmware, device-key hash, the lamp's channel and a fresh nonce) come from
  the Wi-Fi hello or over the BLE link.
- The beacon is refreshed live through LE Set Advertising Data while advertising is
  enabled, as the scan response already is after a rename.
- **The gateway drops the beacon while a control session is open.** Its advert goes back to
  21 bytes, so it costs the phone's link nothing. Its mesh is still announced by its
  members' beacons and by its own Wi-Fi adverts, which it sends anyway.

### 5.2 The presence hello (Wi-Fi, on-channel)

A lamp in no mesh broadcasts a plain envelope frame (epoch 0, mesh id 0), `T_HELLO`, every
5 s ±20 %, on whatever channel its radio is on. That is its AP's channel if associated, and
otherwise the channel it camps on (§5.5):

```text
T_HELLO (0x05), 1 + 30 B: node u16, mac[6], kind u8, firmware u32 (packed semver),
key_hash[8] (SHA-256 of its device public key, first 8 bytes), nonce u32 (rotates every
60 s; the last 4 are honoured), channel u8, flags u8, ble_addr_suffix u16, reserved u8
```

Members already receive every plain frame on their channel (adverts, join requests), so on
the same channel discovery costs listeners nothing. That includes the gateway. Plain frames
never enter the flood (msg.rs). Members answer nothing to a hello, so a hello cannot be used
as an amplifier.

### 5.3 Who advertises and who listens

| Lamp | BLE beacon | BLE scan | Wi-Fi hello | Off-channel Wi-Fi |
| --- | --- | --- | --- | --- |
| In no mesh, no control session | yes, invitable during its pairing window | 3 %: 30 ms about once a second (it learns which meshes are near) | every 5 s | never |
| In no mesh, phone connected (onboarding) | yes, busy | **no** | every 5 s (the phone's AP, so the phone is unaffected) | never |
| Member, no control session | yes | none; 3 % for 60 s when the gateway asks (Nearby list open) | no (its mesh adverts already say it) | never |
| Member with a control session | yes, busy | **no** | no | never |
| **Gateway** | only while no control session is open | **never** | no | **never** |

The scan schedule is the one thing that costs a lamp its own Wi-Fi time: a scan window
blinds the 802.11 receiver. It runs only on lamps nobody is controlling directly. A member
that loses a broadcast during a window is covered by the flood's redundancy, and a unicast
by the sender's MAC retries. A lamp with a BLE link (§7) scans only between its connection
events (the controller schedules that).

**The gap between windows is random:** 650–880 or 1120–1350 ms, 1 s on average
(`scan_gap_ms`, `scan_tick` in `hci.rs`). It was exactly 1.000 s until 2026-12-26. A client
repeats an unanswered connection request after about 1 s, then after more whole seconds. So a
request that fell into a window fell into the next ones too, and the lamp could not be
connected to although it answered everything else. With no gap near 1 s, the first retry
always falls between two windows. The controller only knows fixed intervals, so the host
restarts the scan for each window; the interval it is given (2 s) is only the fallback.

**A window opens between two beacons of the lamp's access point** (`BEACON_CLEAR` in `hci.rs`).
The access point sends broadcast and multicast frames right after a beacon, once each, without
an acknowledgement. One that met a window was lost: with the scan on, a lamp missed 4.4 % of
single lookups of `.local` names, without it 1.3 % (#2213, one C6, 2026-12-29). So once a window
is due, it opens at the earliest 12 ms after a beacon and at the latest 52 ms before the next
one. The beacons' times are reckoned from the last one heard and the interval it states: usually
102 ms, but a Mac that shares its network sends one every 307 ms. The wait comes off the next
gap, so there are as many windows as before. With no beacon for 3 s, or after waiting 350 ms, it
opens anyway.

**Measured (T7, rig-2, 2026-12-20).** Two members both scanning at 3 % ACKed 82–86 % of mesh
unicast attempts at every TX power from 0x0C to 0x14. With scanning capped to 0 they ACKed
95–96 % at every level. A frame that lands in a 30 ms scan window loses every retry, so the
cost is about four times the duty. That is why members do not scan unless the owner has a
Nearby list open; lamps in no mesh have no mesh traffic to lose. The same data showed this
board's loss was the scan, not its TX power (§4, adaptive TX power).

### 5.4 Tables

- **Nearby devices** (every lamp): up to 16 entries {node, BLE address, kind, firmware,
  key-hash prefix, last nonce, role, mesh tag, best RSSI, via (wifi/ble), last heard}. An
  entry ages out after 120 s. When the table is full, the weakest and oldest entry goes
  first. 16 × 32 B = 512 B, in the mesh block.
- **Nearby meshes** (every lamp): up to 8 entries {mesh tag, channel, mode, members heard,
  best RSSI, last heard}. 8 × 12 B. This is how a lamp in no mesh knows which meshes are
  present. It shows in that lamp's own `get_mesh` (`MeshState.nearby_meshes`).
- **The gateway's view**: up to 32 merged entries, keyed by node and device-key hash. Each
  merged entry keeps the best `heard_by` reporter and that reporter's leg and RSSI. This
  answers `get_mesh` (`MeshState.nearby`).

### 5.5 Channels: the decision

A lamp associated to an AP is pinned to that AP's channel. Lamps in one area may sit on
different channels, or have no AP.

| Option | Cost | Verdict |
| --- | --- | --- |
| **BLE as the discovery side channel** | BLE's three advertising channels are common to every lamp. The adverts exist already, and the beacon adds 80 µs per channel per advert. Listening costs the scanner 3 % of its Wi-Fi time, only on lamps in no mesh, and on members only while the owner looks. | **Chosen.** Needs no off-channel Wi-Fi at all, so the gateway's link is untouched by construction. It also gives the invite a way in (§7). |
| Mesh rendezvous / home channel | Lamps on other APs would have to leave their AP's channel to visit it. That means leaving the AP (beacon loss, power-save buffering), plus TX on a channel the AP's clients don't expect. | No: it costs every AP-anchored lamp off-channel time forever. |
| Scheduled off-channel listen windows on non-gateway members | ~120 ms per channel visited, so a full sweep of 13 channels is ~1.6 s. Each visit takes a member off its AP and off the mesh. It finds only meshes whose members transmit during the visit. | No: costly and slow. BLE does the same job better. Kept only as a fallback for a Pi/bridge without BLE (it has a second radio anyway). |

A lamp with **no Wi-Fi at all**:

- It camps on the channel the strongest nearby mesh announces (its beacon gives the tag and
  its Wi-Fi advert the channel; a lamp that hears only BLE camps nowhere new).
- Mesh-only mode (`kModeMesh`, mesh.md §4.2) does the tuning. Until it lands, such a lamp
  reaches its mesh over a BLE link (§7). That is exactly the "member reachable only over BLE"
  case.

### 5.6 Aggregation to the gateway

- Members report on the `STATUS` port with `T_NEARBY`: up to 6 entries per packet, 24 B each.
- Reports are **demand-driven**. They are sent only while the gateway's `NearbyAsk` is in
  force. The gateway floods that every 30 s while some app connection has the Nearby list
  open, and it lapses 60 s after the last one.
- Outside that, a member sends at most one report per 10 minutes, and only when its table
  gained a device. This keeps "devices nearby" warm without steady traffic.
- **Jitter and suppression.** A member waits a random 0–2 s before reporting. It drops
  entries that it overheard another member report with a stronger RSSI during that wait.
  Floods pass every member, so they all overhear each other.
- So the number of reports per Nearby refresh grows with the number of **unjoined devices**
  near the mesh, not with the number of members.

## 6. Invitations

### 6.1 Sequence

```text
 phone            gateway G               member M (heard X)          lamp X (no mesh)
   │ get_mesh ───▶ │ MeshState.nearby: X {node, key hash, nonce, via ble, heard_by M}
   │ sign Invite (admin key) over {mesh, X node, X key hash, X nonce, channel, mode, expiry}
   │ mesh_admin.invite{invite} ─▶ │
   │               │── Command::Invite (admin session, MEMBERSHIP port, flood) ─▶ │
   │               │                        │── T_INVITE (plain) ─────────▶ │  over Wi-Fi if
   │               │                        │   or over a BLE link to X      │  X is on-channel
   │               │                        │                                │ verify (§6.3)
   │               │                        │ ◀── JoinRequest{invited=hash}──│ (pairing window)
   │               │                        │── JoinAccept (ECDH-wrapped) ─▶ │ member
   │ ◀ MeshResult / MeshState: X joined (via M, leg ble|wifi)                │
```

- **Delivery.** Every member that has X in its nearby table *and* hears the `Invite` command
  delivers it. On Wi-Fi that is one plain frame. On BLE, the member opens a link to X (§7)
  if X's beacon says *linkable* and the member is allowed to (§7.2). The gateway delivers it
  itself when it hears X on its own channel. That needs no BLE and no off-channel time.
- **What X gets.** In `T_INVITE`: the mesh id, channel, mode, the admin public key and the
  invite signature. Then, through the existing `JoinAccept`: the mesh key wrapped for X's
  device key, the epoch, the mode and the admin key. After it joins: the session's
  `TIME_BASE`, the scene, the wall clock and groups. These all reach members today with the
  grant broadcast.
- **Wi-Fi configuration** is not in the invite. Once X is a member, the app can send the
  usual Wi-Fi settings message to X through `mesh_send`. That control rides the admin session
  and is MAC'd per receiver. Then X moves to the mesh's AP and its channel, and from then on
  it is a Wi-Fi member. Desk decision D-B is whether the app offers this by default.
- **Joining over a BLE link.** X's `JoinRequest` goes back on the leg the invite came from.
  The member's `JoinAccept` too. Once X holds the key, the link is just a mesh leg.

### 6.2 The invite (signed by the owner)

```text
T_INVITE (0x06), plain, ~150 B:
  mesh_id u32 · channel u8 · mode u8 · target node u16 · target key_hash[8] ·
  target nonce u32 (from X's hello or beacon-triggered link hello) · not_after u32
  (mesh seconds; also bounded by the nonce's 4-minute life) · admin public key[65] ·
  signature[64]: ECDSA-P256 by the admin key over "SMinvit1" ‖ all of the above
```

- The app signs it with the admin key, as it signs grants and rotation orders (meshKeys.ts).
  The gateway refuses `invite` on a connection that is not unlocked, and on a delegate's
  connection (`ADMIN_ONLY`), as it refuses `set_mode`. Delegated invites are a follow-up:
  they would need a delegation chain in the invite.
- Members carry only what arrives as `Command::Invite` under the admin session's MAC, so an
  outsider sending plain frames cannot make them deliver anything. Members do not verify
  the ECDSA signature themselves (that would cost every deliverer ~150 ms of crypto); X
  does, before it acts, so a member that alters an invite only gets it refused.
- The nonce is X's own. An old invite captured on the air cannot be replayed to X later, or
  to another lamp.
- **The gateway keeps asking.** An invite is a plain, unACKed frame, and the command to the
  members an unACKed broadcast; either can be lost (run 51744291154: one member missed the
  command, X missed all three copies of the other). So the gateway sends the command again
  after 0.6, 1.5, 4, 6 and then every 10 s (each jittered by a quarter, and never while a lamp
  control is being repeated) until X is a member, for 90 s at most. A member that missed the
  command gets it then; one that had it, and has used its three tries, makes two more.
  Repeats are harmless: a member carries an invite once per nonce, and X takes one only while
  it is in no mesh.
- **The gateway knows when X joined:** a frame X sealed arrives (its first status goes out as
  soon as it may send). `MeshState.invites` tells the app: asking, joined, or gave up.
- **Old nonces are refused, not sent** (#1814). X honours its last four nonces, so one is good
  for 3 minutes at least after the hello that gave it; past that X drops the invite and tells
  nobody. Only a hello (Wi-Fi, or a Bluetooth link) gives a nonce, not a beacon, so a lamp heard
  only by its beacon stays listed while its nonce ages. Members therefore stamp each nonce and
  report its age (spare bits of the entry's flags; 0 from firmware before it), and the gateway
  keeps the newest, whoever hears X best. An invite that names an older nonce than the newest
  known, or one over 150 s old (`NONCE_OLD_US`: 30 s are left for the invite's way), gets
  `MESH_ADMIN_STALE_NONCE`: nothing is sent, and the gateway asks its members at once. Until
  X's next hello the list shows X without a key hash, as one that can't be invited yet, which
  every app understands. While the list is open a member reads a Bluetooth-only X's hello again
  after 2 minutes. An invite whose nonce gets too old while the gateway still asks reads
  expired. Either way the app asks again by itself, once.
- The gateway keeps two invites going at once; a third replaces the oldest, which reads gave up.

### 6.3 How X decides

```text
 verify signature (ECDSA, ~45 ms on the C6, off the render task: the M7 crypto job)
 target node == me && key_hash == mine && nonce ∈ my last 4 nonces      else drop
 if I hold a mesh:
     accept only if admin_key == my mesh's admin key (a re-invite: new channel, or after
     my state was lost) — never a different mesh                         (foreign: refused)
 else if I hold a "former mesh" record (ejected/left, §6.5) with this admin key:  accept
 else (factory-fresh):
     accept if my pairing window is open (§6.4); otherwise hold it for 60 s and accept
     on a touch confirmation (below)
```

On acceptance X provisions itself like an approval join: `ProvisionSource::Invited`, mesh
id, channel, mode and admin key, but no site secret. It then sends its `JoinRequest`, with
`invited = SHA-256(invite)[..8]` in place of a proof. A member admits a proof-less request
when that hash matches an `Invite` command it holds. So an invite is an `Admit` that also
carries the mesh's coordinates to a lamp that did not have them.

**The confirmation, as built.** A lamp with a touch sensor bound (lamp power's toggle
trigger, e.g. the TTP223 `touch_tap`) says so in its hello (`HELLO_TOUCH`), and the gateway's
Nearby list carries it (`MeshNearby.touch`). While it holds an invite (60 s), its next touch
confirms the invite instead of toggling the lamp (`lm_power_claim_tap`, main.cpp
`poll_power`). The effect keeps running throughout: there is no blink pattern yet. The app
says "Press Join, then touch the lamp within a minute". A lamp with no touch sensor can't be
confirmed in place, so the app does not send an invite that would lapse. It says to power
the lamp off and on (which opens the 10-minute window) and press Join then. The console's
`MESH CONFIRM` does the same on the bench.

### 6.4 Trust model

**Who may invite.** Only the mesh's admin key signs invites. Members deliver them. The
gateway gates the request on the unlocked admin session. Joining always ends in M7's ECDH
wrap to the device key X itself announced.

**How a lamp decides to accept.**

| Lamp state | Accepts an invite from |
| --- | --- |
| In a mesh | Only its own mesh's admin key. A lamp in your mesh cannot be adopted by anyone else. |
| Ejected / left (holds a "former mesh" record) | Its former mesh's admin key, at any time. Any other mesh only under the factory-fresh rule. *Follow-up:* the first implementation keeps no former-mesh record, so an ejected lamp is treated as factory-fresh. |
| Revoked | Nobody until the owner re-invites: members refuse revoked keys (M7). Re-inviting removes the key from the revocation list in the next rotation. |
| Factory-fresh | **The first valid invite, at any time** (owner decision D-911, TOFU). A lamp set to *require a confirmation* (`InviteRx::require_confirm`, opt-in) takes it only during its pairing window (the first 10 minutes after power-on, extended to 10 minutes after a confirmation); outside the window it holds the invite for a physical confirmation (touch sensor, the board's button, or the console's `MESH CONFIRM`) within 60 s. |

**Decided (D-911): TOFU at any time.** The owner chose the simplest rule: a factory-fresh
lamp takes the first signed invite that names it, by node id, device-key hash and a nonce
from its own recent beacon, whenever it comes. The pairing window and the confirmation
remain as an opt-in per-lamp setting. The analysis below is kept for that setting.

**Why a pairing window (the opt-in setting).** Physical access is the only trust anchor a factory-fresh lamp
has. Powering it on is a physical act every lamp supports, including lamps without a touch
sensor or a reachable button. A neighbour's mesh can adopt your new lamp only by inviting it
within 10 minutes of you powering it on, and before you do. They would have to see it in
their own Nearby list in that window and tap Join on it. If that happens:

- the lamp shows in their app, not yours;
- recovery is the way out ([mesh.md](mesh.md) §7.9): switch it off and on six times, then take
  it out of the mesh in the app (or `MESH LEAVE` on the console).

Options weighed (desk D-A):

| Option | Pros | Cons |
| --- | --- | --- |
| Pairing window (10 min after power-on) + touch/button confirm (was recommended; now the opt-in setting) | Works on every lamp. Zero taps for the normal case (unbox, power, Join). Bounded exposure. | A 10-minute race in shared buildings. |
| **TOFU: the first signed invite wins, any time** *(owner's choice, D-911)* | Simplest. Installers never think about it. | A neighbour can adopt any fresh lamp at any time. |
| Always require a touch/button press | Strongest. | Lamps without a sensor or exposed button could never join without the phone. |

**Re-invite and removal.**

- *Eject* (M7) leaves a "former mesh" record (mesh id plus admin key, 72 B in
  `/lfs/mesh.bin`), so the same owner can invite it back at any time without a confirmation.
- *Revoke* blocks the key. To re-invite a revoked lamp, the app drops it from the revocation
  list in the next rotation, then invites it.
- *Factory reset* forgets everything, the former-mesh record included.

**Many meshes in one area.** A lamp in no mesh lists every mesh it hears in its nearby-meshes
table. Each mesh's app lists every unjoined lamp its members hear. Nothing auto-joins
anything: open mode (§7.3a) is unchanged and remains the only auto-join path, and the owner
switches it on explicitly.

### 6.5 Persisted state

`/lfs/mesh.bin` gains:

- the provision source `Invited` (`ProvisionSource` 4);
- an optional former-mesh record {mesh id, admin key, 72 B}, kept after eject or leave and
  erased by factory reset.

`STATE_LEN` grows by 73 B. The decoder still reads the 803 B M7 record: it is versioned by
length.

## 7. BLE links

**Lasting links are off** (`ble_leg::LASTING_LINKS`, 1.20.0). A lamp has one Bluetooth
connection, and without a router that connection is the phone's only way in, so a lasting link
between two lamps kept phones out of both. What is left is in §7.2b. The rest of this section
describes the lasting links as built: the code stays, tested with the switch on, until lamps
can share the connection with a phone.

### 7.1 Transport choice

| Option | Verdict |
| --- | --- |
| **GATT connection on the existing player transport characteristics** (write without response + notify, `[u32 len][payload]` framing, bit 31 of the length = mesh frame) | **Chosen.** Reuses the netstack's GATT DB, reassembler and notify path, and its connection-only heap buffers. Handles are the same on both ends (same DB layout; the beacon's *linkable* bit carries the layout version), so the central needs no service discovery. It is connection-oriented, so coex already schedules it (±7 ms around each connection event). |
| L2CAP credit-based channels (CoC) | Proper flow control, but a new signalling state machine in the host for no gain at our rates. |
| BLE Mesh advertising bearer (connectionless, segmented adverts) | Receivers must scan almost all the time to get any throughput. That would blind their Wi-Fi, which the control-link rule forbids on the gateway and makes costly everywhere. Throughput is tiny (hundreds of B/s). |

### 7.2 Roles and limits

- The lamp **already in the mesh is the central**. It connects to the advertised address
  from the beacon, with a 50 ms interval and a 4 s supervision timeout. It writes the CCCD of
  the peer's TX characteristic, then exchanges MTU (247).
- The lamp it serves (an invitee, or a member with no other path) stays the peripheral.
  Every lamp is a peripheral today.
- **One BLE connection per lamp.** The host has one connection slot. While linked, a lamp is
  not connectable for phones over BLE: it is reachable through the mesh. Its advert switches
  to non-connectable (`ADV_NONCONN_IND`), carrying the same beacon.
- **Who may be a central:** a member that is not the gateway, has no control session, and
  holds no other BLE connection. The gateway never links. If a phone connects over wss to a
  lamp that is a BLE central, the link stays up: unlinking would strand its peer. The lamp
  moves the link to the longest interval (100 ms), and the gateway hands the peer to another
  central when one is in range (the topology knows).
- **When links are made:** to deliver an invite, and to keep a member that has no other leg
  in the mesh. When a member hears no Wi-Fi mesh frames for 30 s and a member's beacon is in
  range, it advertises *linkable* and *wants a parent*, and the strongest eligible member
  links to it. A link with no mesh traffic for 5 minutes closes if the peer has another leg.
- **Coex.** On the central, its interval is known from its own Create Connection, so the
  `coex_timer_cb` anchor math is unchanged. 50 ms gives Wi-Fi ~72 % on that lamp (mesh.md
  §4.3), and 100 ms gives ~86 %. Neither lamp holds a control session, by the rules above.

### 7.2a The link planner (as built)

`MeshStack::plan_ble` runs once per discovery pass. A member with no control session and no
link picks the first reason that applies:

1. **Deliver.** It carries an invite whose target it hears only by beacon (no Wi-Fi hello in
   2 minutes) and that is still a lamp in no mesh.
2. **Parent.** This lamp is an *orphan*: a member that opened no mesh frame from the air
   for 30 s and holds no link. It links to the strongest member of its mesh it heard
   whose beacon is linkable and does not ask for a parent itself. The orphan is the one that
   scans (discovery duty, `Situation::orphan`): its radio carries nothing for the mesh
   meanwhile, and members never scan to look for orphans, so the members' scan budget stays
   "only while the app asks". On an orphan's beacon the *invitable* bit means "wants a BLE
   parent" (informational, and it keeps orphans from choosing each other).
   A lamp still joining over Wi-Fi is no orphan, even though it opens no frame before it
   holds the key: while it searches, and while it joins a mesh it heard on the air, the
   parent scan waits, for up to 20 s (`WIFI_JOIN_US`). The scan would take the shared radio
   and the BLE controller's heap from the join (HITL touch-r1). A search that heard no mesh
   on Wi-Fi has already failed, so a BLE-only lamp looks for a parent soon: 3 s after it
   joined (`JOIN_LISTEN_US`), which is time enough to hear a member that is on Wi-Fi (they send
   a beacon every 0.5 s).
3. **Discover.** The app's Nearby list is open, and a linkable lamp in no mesh is heard
   only by its beacon, so its key hash is unknown. The link reads its hello, then closes.

For Deliver and Discover several members may hear the same lamp. Each waits a delay that
grows as its RSSI weakens (0 at −40 dBm, 4 s at −80 dBm), so the strongest links first. The
peripheral takes one connection, and a loser's attempt times out. These attempts back off for
2 minutes per device (Discover) or 20 s (Deliver), and after a Discover attempt that found
nobody no other starts for 30 s. An orphan tries the same parent again after 10 s, and a
stronger one at once. A Deliver or Parent link stays while its peer has no other
path (only the air or IP counts: the peer's own frames over the link make it a neighbour
too). It closes once the peer is reachable elsewhere, 3 s after it came up at the earliest:
until then neither lamp takes a phone's Bluetooth connection. A
discovery link closes once the hello is in, or after 12 s. An invite delivered over it makes
it a Deliver link: the lamp joins over it, and it may be that lamp's only path. (Closed at 12 s,
it left the new member unreachable for 45 s on rig-2.) An invited lamp that has shown no frame
of this mesh 20 s after the invite ended loses the link again. A lamp that joined (its beacon
names this mesh) leaves the nearby table and any pending delivery.

### 7.2b Short links only (`LASTING_LINKS` off)

- **No Parent link**, and no scan for a parent. A member neither asks for one nor accepts one:
  it closes a link another lamp makes to it at once, whatever version that lamp runs. A lamp
  that no other hears on Wi-Fi is reached by a phone directly, not through the mesh.
- **Deliver and Discover stay**: a lamp on another channel can still be listed and invited. It
  takes the mesh's channel from the invite and joins over Wi-Fi. Discover runs only while an
  app shows the Nearby list, Deliver only for an invite a person sent.
- **A link ends after 20 s** (`SHORT_LINK_US`) by each lamp's own clock, whatever the other
  lamp sends or doesn't. Then both are free for a phone for at least 6 s (`PHONE_GAP_US`).
  The close is ordered again every 2 s while the link is still up. If the other lamp is gone or
  doesn't answer, the Bluetooth controller ends the link by its supervision timeout, 4 s.
- After three links for one invite (`DELIVER_LINKS`) the lamp waits a minute
  (`DELIVER_REST_US`) before the next, unless the person invites again.
- On the cable console `MESH BLE lasting` switches lasting links on until the mesh stops or the
  lamp restarts, for the board tests of that code.

Tests: meshsim `a_phone_gets_into_every_lamp_of_a_mesh`,
`a_new_lamp_on_another_channel_joins_over_a_short_link`, `an_invite_broken_off_keeps_no_phone_out`;
on boards `mesh_phone_in` and `mesh_invite_short`.

### 7.2c What an attempt costs Wi-Fi

The lamp hears no Wi-Fi while it listens for the peer's
advert. A change the app sends has 150 ms to arrive, and mesh repeats come after 400 ms, so what
counts is that a frame's quick radio retries reach past one window. Measured on six C6s (two
rigs, 2026-12-26), the first copy of a change was lost 26 times in 35 with 30 ms windows back
to back (19 changes never arrived), 7 times in 110 with 30 ms of every 60, and never in 431 with
windows of 2.5 to 5 ms (12 to 33 % of the time). Short windows find the peer later: a link is up
in 0.14 s (median) and 0.54 s at most with the whole radio, 0.5 s and 3.2 s with 3.75 ms of every
15 (about 60 attempts each, −24 to −73 dBm). So each reason gets its own shape:

- **Discover: 3.75 ms of every 15** (`CONNECT_GENTLE`), for up to 4 s. Nobody waits for it.
- **Deliver: the whole radio, for 1 s at most** (`CONNECT_FULL`, `DELIVER_CONNECT_US`). Somebody
  has just pressed Add. A change's copies go out 0, 400 and 1,200 ms after it is sent, so one of
  them always falls outside.
- **Parent: the whole radio**, for up to 4 s. Wi-Fi carries nothing for an orphan.

Invites are delivered only to a target heard on Wi-Fi or over a live link. Previously, a
beacon alone counted as "heard", which spent the delivery's tries on the air before a link
existed.

**Fixes the BLE scenarios exposed** (they apply on the air too):

- **Blob serving rotates through the missing chunks.** A requester that cannot hear the
  answers keeps asking for everything; lowest-first serving then resent chunks 0–13
  forever and starved 14–18 for every other fetcher.
- **A fetcher's every fourth request after the first four goes to any neighbour holding
  the blob.** This covers a lost HAVE, and a BLE leaf whose only neighbour is its parent.
- **A gateway list keeps a weaker reporter's key hash.** The member that linked may not
  be the one that hears the lamp best.
- **While asked, a newly learned key hash is reported at once.**

meshsim (`a_ble_only_lamp_is_listed_invited_and_joins_over_ble`,
`a_ble_member_finds_a_new_parent`):

| Step | Result |
| --- | --- |
| Listed with its key hash | 6.0 s |
| Joined over BLE | 8.2 s |
| Control reaches it | 45 ms |
| Worst time skew vs the gateway | 0.36 ms |
| 3 KB effect applied everywhere | 7.0 s |
| Re-parented after its link dropped (the orphan links to the strongest member) | 4.4 s |

### 7.2b The firmware's link (as built, on PR #1156's BLE transport)

The link is one GATT connection over the **player service every lamp already serves**: no
second service, no second advertising set, and the app upload's flow control and link
settings (PR #1156). `netstack::blemesh::MeshLink` holds the logic (host-tested);
`blehost/ble_ffi.rs` and `mesh_glue.h` are thin glue.

- **Frames.** `[u32 BE length][p2p frame]`, as on the app's player link, with bit 31 of the
  length set (`MESH_FLAG`). The receiver's reassembler gives a flagged frame to the mesh
  and an unflagged one to the player protocol. A connection on which the central writes a
  flagged frame is a mesh link from then on.
- **Central.** `BleHost::connect` stops advertising (one connection per lamp), then sends
  LE Create Connection (50 ms interval, 4 s supervision timeout). The host keeps **one**
  host-initiated HCI command in flight across advertising refreshes, scans, #1156's link
  upgrades and this connect (`BleHost::cmd_busy`). On connect it sets the peer up as a GATT
  client: MTU exchange (247), a read of the peer's credit characteristic (8 bytes: this also
  checks the peer has this lamp's handle layout; anything else fails the link), and
  subscriptions to the TX and credit notifications. Frames then go as write commands to the
  peer's player RX, at most the peer's credit window ahead of what it consumed (one write
  request at a time when the peer offers no window yet).
- **Peripheral.** It notifies frames on its player TX, never in the middle of a player
  reply.
- **Not a session.** `improv_ble_central_connected()` is false for a mesh link. The
  sessions count, the kiosk, the app link's interval tuning (#1156) and the post-provision
  teardown are all about phones.
- **Order of work.** Per mesh pass (loopTask): link events and frames from the BLE host go
  to the stack before the tick. After the tick, the leg's order (connect, close) goes to
  the host, and what the tick queued is flushed. A time beacon's departure is predicted
  from the connection-event anchor the coex arbiter already tracks (the last inbound ACL)
  plus the interval, with 100 µs error; a stale anchor (2 s) gives no stamp.
- **Diagnostics.** `MESH BLE on|off` switches the leg. `MESH AIR on|off` (tests) makes a
  bench lamp Bluetooth-only: mesh frames from the air are dropped and air sends complete
  unsent. `MESH INFO`'s `[ble]` line has the leg's counters, its link, and `air=`.
- **Topology.** `MeshNeighbour.ble` marks a Bluetooth link in `MeshState`.

### 7.3 BLE heap and RAM

The netstack host is not Bluedroid: no ~33–43 KB permanent heap (memory fug71). A link costs
the connection-only buffers the player transport already allocates: 1.8 KB RX, 2 KB TX and
1.5 KB of frame scratch. These are heap-backed, alive only while connected (#158's lesson),
and exist today whenever a phone connects over BLE. Scanning adds a 4-slot × 48 B
advertising-report ring, filtered to Splanc beacons in the HCI event handler so reports
never fill the shared 8 × 268 B event/ACL ring: about 200 B static.

## 8. The control link (hard constraint)

- **Gateway:** it never scans BLE, never links over BLE, and never leaves its channel. Its
  advert drops the beacon while a control session is open. It hears on-channel hellos the
  way it hears every plain frame today. `Invite` delivery from the gateway is one plain frame
  on its own channel, and only when it heard the lamp there.
- **Any lamp with a control session** (wss or BLE): no scanning, no new links, beacon *busy*.
- **Discovery traffic in the mesh is low priority.** `T_NEARBY` reports are demand-driven
  and jittered. `Invite` commands are single admin-session floods. Neither enters the gateway's
  control queue (they are not `mesh_send`), so neither can make a `mesh_send` BUSY.
- **Measured, not assumed.** HITL T3 runs the phone's control RTT on the gateway with
  discovery off, then with every member scanning (Nearby list open)
  (`NearbyAsk` in force) and an invite in flight. It gates on p50/p99 and on no drop (§13).
  The round trips are timed at the rig (a relay in the gateway's reservation container stamps
  each ping and pong record), not on the CI runner: the runner's ssh tunnel adds tails of
  +100..+210 ms in both conditions, ten times the 10 ms the gate resolves.

## 9. Scale

- **BLE advert airtime.** One advert event is ~1.4 ms over three channels. The beacon adds
  80 µs per channel per event. Per channel, the adverts load the air with
  `G = N × 0.38 ms / T`.
  - At N = 100 lamps in range with T = 200 ms, G = 0.19. A given advert then collides with
    probability 1 − e^(−2G) ≈ 32 %. That is already today's load, from Improv alone.
  - **Density-adaptive interval:** members move to T = 1 s, and to 2 s when they hear more
    than 32 Splanc advertisers. Lamps in no mesh stay at 200 ms: they need to be found and
    onboarded.
  - At N = 1000 members in range (a hall), T = 2 s gives G = 0.19 again. The adverts of the
    few unjoined lamps remain findable with a few retries.
- **Wi-Fi hellos** come only from lamps in no mesh, every 5 s: ~0.8 ms of air each at 1 Mb/s.
  Fifty unjoined lamps in range cost 0.8 % of one channel.
- **Scan duty:** 3 % on lamps in no mesh; on members only for 60 s while a Nearby list is
  open. Discovery latency at 3 % is a mean of ~7 s (about one 30 ms window per second, against
  adverts every 200 ms on one of three channels). A higher duty was dropped after T7
  measured what 3 % already costs (§5.3).
- **Reports** scale with unjoined devices, not members (§5.6). They are capped by the
  gateway's 32-entry table and the suppression.
- **Tables** are fixed-size: 16 devices + 8 meshes per lamp, 32 at the gateway. Many meshes in
  one area only fill the mesh table, which keeps the strongest 8.
- **Hundreds of thousands of fixtures** means many meshes and many areas. Nothing here is
  global: every cost is per radio neighbourhood and bounded as above.

## 10. Compatibility and migration

- **Additive protocol.**
  - `MeshAdmin` gains `invite = 9` and `nearby = 10` (`MeshNearby{watch}`: open or close the
    Nearby view; it drives `NearbyAsk`).
  - `MeshState` gains `nearby = 35` (repeated `MeshNearbyDevice`) and `nearby_meshes = 36`.
  - Firmware advertises the `"mesh_invite"` welcome feature. The app shows Nearby and Join
    only to gateways that have it.
- **Old members** ignore `Command::Invite` and `T_NEARBY` (`Command::decode` returns `None`:
  ignored) and `NearbyAsk`. A mixed mesh works. Only new-firmware members report and deliver.
- **Old lamps** (no beacon, no hello) never show in Nearby. The M7 path (Add to mesh over a
  direct connection) stays, unchanged, for them and for meshes created before.
- **The open-mode discovery path** stays as is. The presence hello is a separate type.
- **Persisted state** is versioned by length (§6.5): old records restore, new records written
  by this firmware are refused by older firmware. A downgrade loses the mesh, as any
  downgrade across an M7 record change does today. This is documented in the release notes.
- **Migration:** nothing to do. Existing meshes keep working. Their members start reporting
  nearby lamps once updated, and the app's "Add to mesh" flow gains "Nearby devices".

## 11. Budgets (per lamp)

| | Cost | Notes |
| --- | --- | --- |
| Flash | ~+14 KB | Estimated: discovery and tables 4 KB, invite and verification glue 3 KB, BLE leg 3 KB, host scan + central 3 KB, gateway arms 1 KB. Measured per PR against `layout_test` headroom. |
| RAM, mesh off | +~200 B static (scan-report ring) | No other new statics. Tables live in the mesh block. |
| RAM, mesh on | mesh block +0.6 KB (tables); BLE leg ~0.3 KB in its own small allocation | The leg is held by reference, so it adds nothing to the block: MESH ON's block (mesh + tick stack) stays 54,800 B on the C6 player, main's size, pinned at build time in `mesh_ffi.rs`. A re-form after MESH OFF needs that block fresh from a fragmented heap, and main's margin there is about 1.5 KB (56,308 B largest free in the mesh_invite failure of train 1224-336). Gateway merge table +0.8 KB. |
| RAM, BLE link up | ~5.3 KB + ~1.3 KB heap, only while linked | The player transport's buffers, and the leg's TX ring and carried-packet keys (allocated when the link comes up, freed when it goes down; a link that cannot get its ring is closed). |
| Airtime, member | beacon +0.24 ms per advert event; no scan | 3 % RX-blind only while a Nearby list is open. |
| Airtime, gateway | **0** while a control session is open | |
| Airtime, lamp in no mesh | hello 0.8 ms / 5 s; scan 3 % | |
| Crypto | invite verify ~45 ms once per invite (member) and once on X | On the M7 crypto job, below render priority. |

## 12. Shared transport with the device-log work (ctrldrop L3)

The device-log fetch (`GetDeviceLog{node}` relayed through the gateway) and nearby reports
are both **background-class** mesh traffic that must never compete with control.

- **This design adds** a `Background` port class to the BLE leg's priority queue (§4) and to
  the gateway's admission. Background requests are refused while any control is queued or
  was sent in the last 500 ms, at most one is in flight per gateway, and there is a global
  rate cap.
- **The log fetch's L3 should use the same class** rather than its own gate. It then also
  works to members reachable only over BLE, paced to the leg's budget, with no extra code.
- Coordination note: `/workspace/.claude/ctrldrop/DEVLOG-DESIGN.md`, Revision "meshinvite".

## 13. Tests

**Host** (cargo via Bazel, `//firmware/mesh:mesh_test` and friends):

- discovery: beacon and hello codecs (golden bytes), table bounds and ageing, the
  merge/suppression rules, the role policy table of §5.3 as a pure function.
- invite: sign/verify against `host_keys::AdminSigner`; nonce freshness; foreign-mesh refusal;
  pairing window; former-mesh re-invite; revoked refusal; `JoinRequest{invited}` admission.
- BLE leg: framing (bit 31), fragmentation, priority classes, coalescing, the budget, the
  link-on-demand policy. The loopback air gets a BLE leg, so `MeshStack`s exchange invites
  and joins over Wi-Fi only, BLE only, and mixed.
- meshsim: `invite_over_ble`, `foreign_mesh_cannot_adopt`, `ble_only_member_gets_scene`.
- web: the Nearby section model and DOM (Join button per row), and `invite` op wiring.

**HITL** (`//pi/hitl/harness:mesh_invite`, 3–4 C6s on one rig; DUT serial logs attached to
every failure):

| Test | Setup | Pass |
| --- | --- | --- |
| T1 invite from the gateway, lamp with no Wi-Fi | a = gateway (wss), b = member; c factory-fresh (mesh state erased, no Wi-Fi creds: reachable only over BLE/console) | c appears in a's `nearby` (via b, leg ble); `invite` → c joined via a BLE link from b; c renders the mesh scene; c reachable by `mesh_send` |
| T1b invite from the gateway, on-channel | c on the rig AP, no mesh | c in `nearby` via a (wifi); invite delivered by a; joined |
| T2 foreign mesh can't adopt | a second admin key forms mesh F on b′ (a 4th DUT, or b after leaving); c is a member of mesh A | F's invite to c (signed by F's admin, valid nonce) → refused (`[inv] refused foreign`), c stays in A; a fresh c outside its window → held for confirm, refused at timeout |
| T3 control link unaffected | a gateway with a wss client | control RTT timed at the rig (`time_sync_ping`, 20 Hz, 3 interleaved blocks of 100 per condition) with discovery off vs. members scanning + `NearbyAsk` + an invite in flight: p50 Δ ≤ 2 ms, median-block p99 Δ ≤ 10 ms, 0 drops, 0 BUSY |
| T4 mixed Wi-Fi + BLE mesh | b on Wi-Fi, c BLE-only via b | `mesh_send{set_brightness}` to all: b and c OK in 8/8; topology shows c's leg as ble |
| T5 BLE member's time | as T4 | `apply_at` skew c vs. a over the BLE leg: report; gate ≤ 5 ms |
| T7 adaptive TX power (D-906, `//pi/hitl/harness:mesh_txpower`) | rig-2: c6-71226c (the board that loses frames at 0x14) and a peer, mesh formed, effect running, the rig's DUT TX cap lifted for the test (`WIFI TXATTEN 0 temp`, restored on exit; under the cap every level goes out at 0x04), 500 ACKed unicasts a → b per phase | held no worse than fixed 0x14 measured in blocks interleaved with the held phase's (a gap over 2 points that the 8 block pairs show beyond noise, one-sided t at 1 %), no resets, render fps not down > 10 %; where 0x14 delivers ≥ 93 % per attempt, the loop also leaves the top, settles ≤ 0x12 and makes ≤ 4 level changes while held with no frame lost, plus ≤ 4 after a lost frame and ≤ 2 for each further one in the same disturbance (below that they are notes: no level holds the target, so the loop rightly searches); when neither 0x14 nor held reaches 90 %, the run FAILS as ungraded with the channel evidence, never a SKIP (D-648) |
| T6 member-delivered invite | the gateway cannot hear c (c off-channel), b can over BLE | delivered by b, `heard_by = b` (this is T1's path, asserted explicitly) |

## 14. PR plan (stacked)

1. **Discovery and advertising** (this doc first): the beacon and hello codecs, the role
   policy, the host's live advert data, LE scanning with Splanc-only report filtering, the
   scan scheduler. Host tests.
2. **Nearby tables**: per-lamp devices and meshes, the gateway merge, `T_NEARBY` and
   `NearbyAsk`, and `MeshState.nearby` / `nearby_meshes`. Host tests.
3. **Invite protocol**: `T_INVITE`, `Command::Invite`, `JoinRequest.invited`, the pairing
   window, the former-mesh record, `MESH CONFIRM`. Host tests and meshsim.
4. **BLE link leg**: `Legs` (air + IP + BLE), the GATT central role in the host, link policy,
   priority and budget, time over BLE. Host tests.
5. **Gateway arms + HITL**: `mesh_admin.invite` / `nearby`, the proto, the app's TS types,
   `//pi/hitl/harness:mesh_invite` (T1–T6).
1b. **Adaptive TX power per link** (D-906): `txpower`, the air leg's per-attempt samples
   and per-frame power, console and MESH INFO. Host tests and HITL T7.
6. **App**: Nearby devices with a Join button per row; screenshots on phone and desktop, dark
   and light.

## 15. Owner decisions (Review Desk, one per item)

- **D-A (desk D-911): physical confirmation for a lamp's first adoption.** Options: (a) pairing window
  plus touch/button confirmation *(recommended)*, (b) TOFU at any time, (c) a touch/button
  press always. **Owner chose (b)**: a fresh lamp takes its first invite at any time; (a)
  stays as the opt-in `require_confirm` setting.
- **D-B (desk D-912): the app offers to move an invited lamp onto the mesh's Wi-Fi.** Options: (a) offer
  it after the join, default on, through `mesh_send` *(recommended)*, (b) never: BLE-only
  members stay on BLE, (c) only on request. Implementation proceeds with (a).

## 16. Risks

- **The controller blob's central role is unverified.** Arduino's prebuilt controller config
  ships no sdkconfig to read. PR 4 probes LE Read Supported States at bring-up and logs it.
  If central is missing, the BLE leg can carry invites only (connectionless, invite-sized:
  six 31-byte adverts) and BLE-only membership waits for a controller config change. The
  design does not depend on it otherwise.
- **The 8 × 268 B HCI ring** shared by events and ACL. Reports are filtered in the event
  handler, before the ring, so a busy hall cannot starve a link or Improv.
- **Coex on a BLE central.** Its Wi-Fi share drops to ~72 % at 50 ms. It has no control
  session by rule, but its own AP link (if any) and mesh RX lose that share. HITL T4 measures
  the member's render fps (effects keep running) and its mesh delivery.
- **Pairing-window race** (D-A).

## 17. The channel of a mesh with no AP (follow-up, after the stack)

### 17.1 The problem

A mesh anchored to an AP follows the AP's channel (`ChannelRule`, mesh.md §4.2), and that
stays. A mesh with **no AP** never chooses its channel:

- An unassociated lamp's radio sits on the placeholder channel 6 (`g_chan` in
  `netstack_transport.cpp`).
- When such a lamp forms a mesh, the gateway arm stages that radio channel into the
  credentials. `mesh_admin` form with `channel = 0` takes `m.staged.1`, so in practice
  every AP-less mesh lands on 6. Only `channel = 0` through `Credentials` falls back to
  `derived_channel(mesh_id)` ∈ {1, 6, 11}.
- Channel 6 is the most interfered channel at every rig. The TLS agent's survey
  (`.claude/tls16/mspk/survey.txt`) records group-addressed delivery of 49–93 % against a
  95 % gate.
- Every AP-less mesh in a building piles onto it.

The mesh's critical traffic already partly protects itself:

- Data floods (controls, membership, effect pages) go out as one **ACKed, retried unicast
  per live neighbour** under the default `GroupPolicy::Unicast`, which M3a measured at
  100 %.
- **Time beacons are one bare broadcast** (`TxClass::Time`, never retried).
- A fan-out falls back to a broadcast when no neighbour is known.

### 17.2 Choosing a channel at formation

The forming lamp (the gateway-to-be) surveys the candidates before it stages the channel.

- **Candidates:** the three non-overlapping channels 1, 6 and 11, the same set
  `derived_channel` uses. Regions with 12/13 add nothing that does not overlap.
- **Why a survey is allowed here:** an AP-less mesh's control link is the phone's BLE link,
  and the Wi-Fi radio carries no control traffic. Formation is a one-off. The render task
  keeps running throughout.
- **The survey:** 3 rounds × 3 channels × a 120 ms dwell, about 1.1 s in all, interleaved
  so a burst on one channel does not decide.
- **Measured per channel:**
  - (a) **busy airtime**: the fraction of dwell time the RX ring held frames, from the
    netstack's reaped RX vectors (lengths × rate).
  - (b) **other meshes**: Splanc mesh adverts heard on the channel. The BLE presence
    beacons of other meshes also count; they carry the mesh tag but not the channel, so the
    survey reads the channel from the adverts.
  - (c) **APs**: beacons from APs that are not ours.
- **Score:** `busy_permille + 150 × meshes + 50 × APs` (lower is better). On a tie the order
  is 1, 11, 6, so 6 loses ties.
- **Result:** the channel goes into the credentials and the `JoinAccept`, as today. A lamp
  joining later learns it from the `JoinAccept` or, over BLE, from the link.

### 17.3 Re-evaluating and migrating the whole mesh

**What members measure (already counted).** Every member's air leg tracks:

- per-neighbour ACK rates: `Link.tx_pct`, from the fan-out unicasts;
- time beacons heard against expected (the gateway's beacon period is known).

Members report both in their existing `STATUS`/topology records; no new traffic.

**Trigger** (gateway only):

- The mesh-wide **median link delivery is below 80 %**, or the time-beacon receipt is below
  70 %, **for 5 minutes**.
- No move in the last 30 minutes.
- No blob or effect share in flight.
- The hysteresis keeps a busy hour from causing churn.

**Scouting.** The current channel's score comes from the members' reports.

- Candidates are surveyed by **one scout at a time**: a member with no control session, no
  BLE link and not the gateway.
- The scout makes 120 ms off-channel dwells, at most one every 10 s, as the gateway's
  admin-session command `ScanChannel{ch}`.
- Its mesh frames ride the fan-out retries (2–12 ms backoff), and a 120 ms absence costs a
  few retried frames.
- The gateway itself never leaves the channel (§1 rule).

**Moving.** The gateway moves only if a candidate scores ≥ 25 % better.

- It floods **`ChannelMove{to, at}`** as an admin-session command (sealed and signed like
  any command), with `at` = mesh time + 3 s.
- Members repeat it in their next two time beacons' payload slot. At `at`, every member
  retunes. Mesh time is synced to ~1 ms (T5), so the mesh moves within one beacon period.
- The new channel is persisted in `MeshState` (`/lfs/mesh.bin`), so a reboot comes back on
  it.
- The gateway's own BLE control link is unaffected.

**Stragglers.** A member that missed the move hears no neighbour for 10 s.

1. It first opens a BLE link to a member it hears by beacon (its own mesh tag). The link
   hello carries the channel. (Not while lasting links are off, §7.2b: then only the sweep.)
2. Failing that, it sweeps 1/6/11 for its mesh's adverts, at 200 ms a channel. This reuses
   `ChannelRule`'s existing `Camp` action, which already reports "our mesh's adverts
   announce another channel".

**Discovery across channels** needs nothing new. BLE beacons are channel-independent (§5), and
invites and joins already go over a BLE link when the channels differ (§6, §7).

### 17.4 Critical floods on a shared channel

| Traffic | Today | After |
| --- | --- | --- |
| Controls, membership, effect pages (`TxClass::Data`) | ACKed unicast per live neighbour, ≤ 4 tries | unchanged |
| Data with no neighbour known yet | one broadcast | **sent 3 times** (20 ms apart; receivers already drop duplicates by envelope counter) |
| Time beacons (`TxClass::Time`) | one broadcast, never retried | **ACKed unicast per live neighbour, retried.** Two-step: each beacon carries the completion stamp of the previous beacon *to that neighbour* (the ACKed attempt's stamp), so a retry never carries a stale stamp. Above 8 neighbours, a broadcast every other period keeps the airtime bounded. |
| `ChannelMove` | — | a Data command (ACKed fan-out), repeated in two time beacons |
| Discovery (hellos, adverts, BLE beacons) | broadcast | unchanged (periodic, loss tolerated) |

The time-beacon change also stands on its own, for AP-anchored meshes on a busy AP channel. It
goes first, in its own PR.

### 17.5 Tests

- **meshsim:**
  - a per-channel loss model (channel 6 at 30 % broadcast loss);
  - formation picks the quiet channel;
  - sustained loss → `ChannelMove` → every member on the new channel within one beacon
    period;
  - a straggler finds the mesh over BLE, and again by sweeping;
  - 0 control drops and effects never park;
  - time sync within 5 ms at 30 % loss with unicast time beacons, against today's broadcast
    beacons, which fail it.
- **HITL `mesh_channel`** (AP-less, 3 DUTs):
  - formation's survey and score logged;
  - forced migration with an effect running (all members retuned within 1 s);
  - control 100 % across the move;
  - render fps not down more than 10 %;
  - one DUT held off-air through the move finds the mesh after.
- **HITL `mesh_invite` T5** repeated with unicast time beacons.

### 17.6 PR plan (after this stack)

1. **Unicast time beacons + triple no-neighbour broadcast** (crate + meshsim; firmware stamps
   per attempt).
2. **Survey at formation** (the netstack's dwell and RX-busy counters; `mesh_admin` form takes
   the chosen channel when `channel = 0`).
3. **`ChannelMove`, scouting and straggler recovery** (crate + meshsim + firmware retune; HITL
   `mesh_channel`).

## 18. Mesh-only members ("camp" mode)

Owner rule: a mesh member never needs the router. The backhaul is raw 802.11 frames on one channel (§4), so a member only needs its radio on the mesh's channel. ctrlsoak proved it on main: two members held off the AP took 112 relayed controls, 7,360 slider moves and two effect shares with 0 drops (`.claude/ctrlsoak/FINDINGS.md`, "Members off the bench AP"). That run kept the members off the AP with a console trick, though. The firmware had no such mode: a member came back onto its stored network after a reboot, and could not follow the mesh to another channel.

### 18.1 The rule

- **What camping means.** A member with `MeshState.camp` set never associates with an AP. Its radio sits on the mesh channel. It has no IP address and is reached only through a gateway: controls, shares, and its firmware updates (§19).
- **Who camps:**
  - A lamp that joins by **invite** camps by default. The invite carries the mesh channel (§6), so no Wi-Fi credentials ever cross the mesh. This settles D-912: there is nothing to offer.
  - Lamps provisioned by the app (the ones that formed the mesh, usually including the gateway) do not camp.
- **Turning camp off.**
  - The admin can toggle camp per member with `mesh_admin set_camp{node, on}`, a sealed admin command, for example to make a member a second Wi-Fi gateway.
  - New Wi-Fi credentials on the lamp (PROV or Improv) are the user's intent to join a network, so they turn camp off.
  - Leaving the mesh clears it, because the state is erased.
- **A camped lamp can still be a gateway**: for a phone on BLE, its control link does not use Wi-Fi.
- **Effects keep running throughout.** Rendering never waits on the radio.

### 18.2 The channel

The mesh is where its members with an access point are. Their encrypted time beacons say where that is.

- **Where a camped member sits:** `MeshState.channel`. It is persisted (`/lfs/mesh.bin`, flags bit 4 = camp), so a reboot comes back camped on it with no join attempt.
- **What a beacon says** (`link.rs` `Here`): the channel on which a member with an access point was last known, how long ago that was, the sender's free relay slots, and which lamp is searching, if any. The age travels with the channel and only grows, so mesh-only members cannot keep each other believing an old one. A beacon from before 1.20.0 has none of these fields. Its sender counts as a member with an access point on the channel it was heard on.
- **Following the mesh.** When a beacon names another channel, that becomes home and is persisted. The radio stays 2.5 s on the old channel and repeats the news in its own beacons, so members that hear only this one move too.
- **Who counts as a member.** A lamp whose beacon opened with the mesh key: for the gateway's member list (a shared effect waits for everyone on it), for the relay credit that paces bulk, for the hop count and for an invite that has arrived.
- **Lost altogether.** If no member's beacon is heard for `CAMP_LOST_US` = 8 s of listening, the member sweeps. Time the radio spends in the lamp's own Bluetooth connect does not count: in train 1227-485 two such connects kept a camped member deaf for about 7 s, it swept, and it lost every control for the rest of the phase. The sweep:
  - first stays 2.2 s more on home, so a few missed beacons cost no channel change;
  - then 1, 6, 11, then 2–5, 7–10, 12–13 with home skipped, 1.1 s on each (two beacon periods); a dwell the lamp's own connect interrupts starts again;
  - stops at the first beacon of its mesh, adopts the channel and persists it.
- **Only mesh-only members left.** They hear each other, so none of them is lost, but the mesh may have moved on without them. One of them searches while the others stay:
  - it says so in its beacon for 1.5 s; if two start together, the lower id goes on;
  - it visits each other channel for 0.6 s and is home for 1.9 s in between, so a command sent meanwhile reaches it with its next copy (the gateway sends that after 0.65 s instead of 0.4 s while a lamp searches);
  - when it finds the mesh, all move together, as above; when it does not, the next search follows after 1, 2, 4 up to 30 minutes, usually by another lamp;
  - it waits until the mesh has not been used for 60 s, but for 5 minutes at most, and the lamp an app is connected to never searches while in use;
  - a mesh that never had a member with an access point (flags bit 5) does not search at all.

### 18.3 Firmware

- **Transport gate** (`netstack_transport.cpp`), polled after each mesh tick through `ns_mesh_get(m, 12)`, which returns the camp channel or 0:
  - While camping, `autonomous()` is false: no background scans, no joins.
  - An association that exists when camp turns on is dropped. The credentials are kept.
  - The radio is tuned to the camp channel, and `g_chan` follows it so a cancelled sweep comes back there.
- **The sweep** reuses the background-scan hop (`bgscan_tune`), but listens for our mesh's beacons instead of an SSID.
- **Reporting and control:**
  - `get_mesh` reports `camp` and the channel.
  - The console has `MESH CAMP on|off|ch <n>` (`ch` moves the home: the HITL loses the mesh without touching the AP).
  - `[wifi]` status says `mesh-only (camped on ch N)`.

### 18.4 Tests

- **meshsim** gains per-node radio channels: a frame reaches only stations on its channel.
  - An invited member camps on the mesh channel.
  - A reboot comes back camped.
  - The gateway's AP moves 1 → 11: every member follows within 25 s, controls resume, and effects never stop.
  - A member held on a wrong channel finds the mesh by sweeping.
  - `set_camp` off and back on.
- **HITL `mesh_invite --camp`** (3 DUTs):
  - The invited member camps on the mesh channel and never associates afterwards: no lease and no association lines.
  - Relayed controls reach it 100 % of the time, checked after each of the steps below.
  - After a reboot it is back as a member with no association.
  - Its home is moved to ch 13 (`MESH CAMP ch 13`); it sweeps and finds the mesh again. (Moving the AP itself is off-limits: HITL changes DUTs only.)

### 18.5 A lamp without a router

A lamp the app added does not camp: it may join a router. Two such lamps used to lose the mesh for good, because only camped lamps swept (the others only logged the channel the mesh announced):

- **It has no Wi-Fi details.** It stays on whatever channel it booted on. Reproduced on two C6: 90 s next to its gateway on another channel, nothing heard.
- **Its router is gone**, and the rest of the mesh is on another channel.

Such a lamp now uses the same search (§18.2), and stays a lamp that may join a router: the camp flag does not change.

- **When it searches** (`mesh_search_wanted`, `wifi_scan.h`): it is in a mesh, not associated, and either has no Wi-Fi details, or its router has been unseen for `kMeshSearchAfterS` = 60 s and the last router sweep missed it too. Never while an Improv client waits for a join.
- **The router keeps its place.** Its background sweeps go on as scheduled, and the first one that sees it ends the search; the lamp then joins as always. Time a router sweep takes the radio away does not count as time without the mesh.
- **A lamp that hears its mesh is not lost**, but it may be out of touch: see "Lamps that hear each other" below.
- **When every lamp searches.** Lamps that sweep in the same order at the same pace could miss each other for ever. Two rules prevent it:
  - After a full round without the mesh, a lamp either sweeps again or stays on its home channel for one round (14.3 s), by a coin of its own. As soon as one stays while another sweeps, they meet.
  - While it sweeps, its adverts announce the channel it is on, not the one it left. They say "no contact", so a group doesn't follow it to a channel where nobody stays.
- **The first round always sweeps**, so a mesh on an AP's channel is found within the bound of §18.2.

**Lamps that hear each other.** Two lamps next to each other never count as lost, even when the mesh has moved without them. That happens in two ways: a router changes its channel and the gateway follows it, or two searching lamps meet on a third channel. Camped lamps (§18.2) are affected as well. In a model without the rule below, lamps left behind stayed there in nearly every run.

- **Contact.** Every advert says how old its sender's last contact with a lamp on a router is, direct or through others. It takes the top four bits of the advert's MTU field, which no firmware reads, in steps of 4.3 s: 1 is on a router now, 15 is a minute or more, or never. Ages are rounded up and lose another 0.5 s per hop, so stale lamps cannot keep each other's contact fresh. A gateway that loses its router ages like the rest.
- **Looking around** (`Camp::scout`). A lamp that hears others but has had no contact for 60 s visits one other channel for 1.0 s, then goes home and sends its next beacon at once (a neighbour that streams stops sending to it after six misses, until it hears it again). The 1.0 s run on even if its radio is busy, so it is never still away in the next lamp's turn.
  - Lamps take turns by node id on mesh time, and split the channels between them. One is away at a time, and each is home at least three quarters of the time.
  - Two or more lamps cover all channels in about 40 s. They look for four minutes on end, from 60 s after the last contact, because a look can miss the mesh when adverts are lost. After that they look for 36 s every 10 minutes. Any new contact starts this over.
  - Whose turn it is and which channel follow from mesh time alone, so missed turns never set two lamps on the same channels. One lamp still gets round all of them if its partner never looks (older firmware, or an app connected).
- **Asking and answering.** A lamp on a look sends its advert every 0.2 s. A lamp in contact answers one from a lamp without contact with its own next advert, within 80 ms. Lamps of 1.19.5 or older are not answered.
- **What counts as found.** Only a lamp with fresher contact, or another group without contact on a lower channel. So two stale groups gather on one channel and cannot swap.
- **The finder tells the others.** It goes home first and announces the new channel for 4 s; the others follow, and then it goes too.
- **When it never looks.** While an app is connected to this lamp, when a timed change is due within 2.5 s (`ns_mesh_set(33)`), or if no lamp of this mesh was ever known to be on a router (`knows_router`, saved with the next change of the mesh state). A mesh without Wi-Fi loses nothing.
- **While someone drives the group** through another lamp (a control, an effect or a visitor's play came over the mesh in the last 20 s; topics don't count), the first search starts two minutes later. No longer than that, and the short searches after it don't wait: a program that sends for hours must not keep the group off the router.
- **A control sent while a lamp looks** still reaches it. One that wants an answer is sent again anyway (`RESEND_US`). One without, such as a slider's move, is said again by the gateway 1.3 s after the last one and 1.3 s after that (`keep_again`), only while the group is out of touch with its router; right after the group moved, from 4.5 s after the move, when the finder has followed. Twice, because one copy can get lost on the air, and the lamp that could pass it on is often on its own look just then (the turns are 1.5 s apart). Up to four different controls are kept (192 bytes together; the oldest is said at once when a fifth comes), and a newer value of the same control takes the older one's place, also when the gateway hears it from another gateway. A copy has the sequence of the first, so a lamp that has it does not take it, and one that has something newer takes only what that did not change (`late.rs`). Not covered: a control that needs more than one packet (more than about eight lamps), and one older than the first control a lamp takes in a session.
- **Back on a router**, a lamp sends an advert at once instead of at the next regular time.
- **How long it takes** (model, 2 to 5 lamps, up to 30 % of adverts lost): lamps left behind are back within 131 s. If the router was away for more than about five minutes and returns on another channel, it takes up to 10 minutes, rarely 20.
- **The price** with the router gone for an hour: each lamp misses 1.4 to 1.8 % of the messages, from its own looks. A sender without an app looks around too: its topics wait until it is back (at most 1.0 s), and then only the newest values go out.
- **Older firmware** (up to 1.19.5) sends 0 there, which counts as no contact, so an old lamp never keeps a new one from looking. It reads nothing new itself, and follows the channel the finder announces. One case stays open: if the only lamps on the router's channel run 1.19.5 or older, and that channel is higher than the group's, a look doesn't recognise them as the mesh with the router, and the group stays where it is.

**Wiring and tests**

- **Firmware:** `ns_mesh_set(32)` says a search is wanted, `ns_mesh_get(20)` is the channel to be on. `g_chan` follows it, so a router sweep comes back there.
- **Tests:** `two_lamps_that_both_sweep_meet` (crate), `a_lamp_without_a_router_finds_the_mesh_on_its_channel` and `lamps_that_all_lost_their_router_find_each_other`, `lamps_that_hear_each_other_still_find_the_mesh`, `looking_around_leaves_a_working_mesh_alone`, `a_group_that_is_driven_without_end_still_gets_back` and `a_lamp_that_sweeps_by_does_not_draw_the_others_away` (meshsim), `a_lamp_without_a_router_looks_for_the_mesh` (FFI), `mesh_search_waits_for_the_router` (Wi-Fi policy).

## 19. Member firmware updates over the mesh

**The constraint.** The C6 has no staging partition: the loader writes the app slot in place, and recovery is the loader (`docs/design/ota.md`, flash layout). A member therefore takes its update the way any lamp does, in the loader. The only difference is the transport: a one-hop 802.11 tunnel from a proxy member, instead of wss from the phone. The member's own render stops while its loader runs, as in every OTA. Every other lamp keeps rendering.

### 19.1 Flow

1. **App → gateway.** `mesh_ota_begin{node, manifest}` is a new gateway-only arm, never in `RELAYED`. It is the 108-byte signed manifest. The gateway refuses with BUSY if:
   - another member update is running (one at a time per mesh);
   - the target is not heard directly on Wi-Fi (v1; see §19.4);
   - the target is the gateway itself (that is the normal OTA).
2. **Gateway → member.** The gateway sends a sealed admin command, `OtaHandoff{manifest, proxy MAC, channel, session key K (16 random bytes), deadline}`. It goes over the mesh as ACKed Data, like any control.
   - The member's app checks the offer, as `ota_check_offer` does today: shape, board, size and version order.
   - It writes the handoff record to NVS: `handoff = MESH`, peer MAC, channel, K, mesh tag.
   - It replies OK and restarts into the loader 400 ms later.
3. **Loader in mesh-handoff mode.** The radio comes up unassociated on `channel`; there is no wss. The unchanged OTA wire dispatch runs over the tunnel: `on_begin` / `on_chunk` / `on_finish`, the same manifest signature, key epoch, security floor, resume record, SHA-256 read-back and `esp_image_verify`.
4. **Streaming.** The phone sends `ota_chunk{node}` to the gateway. The gateway forwards each one through the tunnel and returns the loader's `ota_status`.
   - The window is 1 end to end, so the gateway holds a single 4 KB chunk. That buffer is allocated only while a member update runs.
5. **Finish.** The loader reports INSTALLED and boots the app.
   - The member comes back camped and rejoins the mesh.
   - Its health check counts "mesh joined" where a wss lamp counts TLS. It then marks the image valid, or rolls back as today.
   - The gateway sees the member's STATUS with the new version and reports `mesh_ota_status{DONE, version}` to the phone.

### 19.2 The tunnel

- **Frames.** 802.11 unicast data frames between the proxy and the loader, with the splanc OUI/ethertype.
  - Header: `{magic, session tag (4 B), seq u16, frag i/n, kind}`, payload ≤ 1,400 B.
  - Tag: HMAC-SHA256 truncated to 8 B, keyed by K over the header and payload (the C6's SHA accelerator). A frame with a bad tag or an old seq is dropped, so nobody else can inject or replay into the session.
  - The image's authenticity stays with the manifest's ECDSA signature, checked by the loader. K never leaves the mesh's sealed envelope.
- **Reliability.** Each OTA message (a 4 KB chunk is 3 frames) is sent stop-and-wait. The MAC ACKs each frame; the tunnel acks with the loader's `ota_status`. Retries: every 250 ms, up to 8 times.
- **The control link comes first.** The gateway keeps its own app session, and member traffic is unaffected:
  - The tunnel uses none of the fan-out op slots: it has its own one-slot proxy state, so a member OTA can't cause BUSY for controls (the ctrldrop findings).
  - Its frames go after the mesh outbox (control and time first), with at most one in flight.
  - The gateway's loop never blocks on it.
- **Failure handling:**
  - If no tunnel frame arrives for 120 s before `on_begin`, the loader returns to the untouched app (the `OTA_HANDOFF_STAY` path).
  - Mid-write, it stays in loader recovery and keeps listening on the channel; the gateway can resume from the persisted offset.
  - Its beacon in recovery says so, and the app lists it as "needs update".

### 19.3 Estimate

The app image is about 2.16 MB: 540 chunks of 4 KB.

| Hop | Cost |
| --- | --- |
| Phone → gateway (wss, window 1) | about the 35 s it takes today |
| Tunnel | 3 frames × about 2 ms per chunk |
| Loader | flash erase/write, as today |

End to end: about 1–2 minutes. The HITL test measures it.

### 19.4 Not in v1 (desk decision)

- **Members two or more hops away.** A member that hears the target directly becomes the proxy. The gateway streams it 4 KB pages over the mesh as bulk (§9 budgets) and the proxy runs the tunnel.
- **BLE-only members.** The loader has no BLE host; adding the #1156 host to the loader is its own project. Until then, a BLE-only member is updated by first bringing it into 802.11 range.

### 19.5 Tests

- **Crate `ota_tunnel`** (no_std; shared by the gateway proxy and the loader): sender and receiver state machines.
  - Host tests with loss, duplication, reordering, replay, a bad tag and a wrong session.
  - Resume from an offset.
- **meshsim:**
  - The handoff command reaches the member.
  - The member goes dark (its "loader" is a tunnel receiver in the sim) and the tunnel completes.
  - Meanwhile 60 Hz controls to the gateway and the other members: 0 drops, 0 BUSY.
  - The member rejoins camped with the new version.
- **HITL `mesh_member_ota`** (3 DUTs, test-key signed image):
  - Member c is camped off the AP and updated through gateway a.
  - The harness holds 60 Hz control on a's wss the whole time: 0 drops, 0 BUSY, RTT p99 logged.
  - c comes back camped with the new version, and relayed controls to c are 100 %.
  - Bad-signature and tunnel-cut cases: c ends on its old app, or in recovery with resume.

### 19.6 PR plan (stacked on this stack)

1. This design.
2. **Camp:** crate (`MeshState.camp`, the camp/sweep state machine) and meshsim channels and scenarios.
3. **Camp:** firmware (transport gate, `ns_mesh_get(12)`, console, `get_mesh`) and HITL `mesh_invite --camp`.
4. **`ota_tunnel`:** crate and host tests.
5. **Loader mesh-handoff mode:** the tunnel receiver.
6. **Gateway proxy, `OtaHandoff`, proto arms**, meshsim scenario, HITL `mesh_member_ota`.
7. **App:** "Update" on a member in the mesh screen.
