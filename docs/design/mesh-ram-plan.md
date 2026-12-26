# Every lamp joins a mesh: removing the LED/mesh RAM limit

Status: plan, 2026-12-26 (D-966). Measured on main fe1f13d174 (after #1716 and #1622) on
hitl-rig-5 c6-70c6bc (section 2), and the mesh state's layout from a size probe of the same
commit (section 4.1). Reviewed with the #1741 author.
#1688's message ("Too many LEDs to join a mesh by itself") is a stopgap. This plan is how it
goes away.

The owner (D-966): "the user should not be exposed to these sorts of implementation details.
In the limit, things 'just work' because the system is designed upfront such that it 'just
works'. The user should not have to be aware that number of LEDs and ability to join a mesh
are related by way of RAM pressure."

**Goal.** Every C6 lamp we support, up to 1,024 LEDs per channel on both channels, listens,
joins and is controlled with no message and no button. Done means #1688's message, the
"Join anyway" path, `MESH ON`'s heap-floor refusal and `MeshState.listen.too_many_leds` are
deleted, and a HITL gate proves 1024+1024 listening, joining and taking control.

## 1. Why there is a limit

A lamp in no mesh turns the mesh on to listen for one to join (mesh.md §7.3a). The mesh needs
one block, taken **on demand** at runtime:

| Part | Bytes | Source |
|---|---:|---|
| Mesh state (`ns_mesh_size`) | 40,752 | probe, main fe1f13d174 |
| Tick stack | 14,336 | `kTickStack`, one stack in the block (`esp_execute_shared_stack_function`) |
| **Block** | **55,284** with #1741 (rounded to a TLSF class start); 55,104 + 12 B poisoning today | |
| Headroom discovery keeps | 40,960 | `kHeapFloor` 24 KB + `kBleConnect` 10 KB + `kAfterOn` 6 KB (`mesh_disc_pause.h`) |
| **Free heap needed to listen** | **~96 KB, with 55 KB of it in one piece** | |

On-demand has three costs:
- **The 40 KB headroom.** It exists only because the block arrives after the runtime has
  taken its share, so it has to leave the runtime's worst moment (a phone connecting,
  ~9.7 KB at once; the app's TLS session) room on top. That headroom is counted twice: the
  boot already reserves 59 KB (`kRuntimeHeapReserve`) plus the 24 KB floor for exactly those
  states, before it sizes the LED buffers.
- **Contiguity.** The block must be one piece after the heap has been in use. A freed block
  comes back only if nothing lands next to it. The BLE controller's scan memory does: 76 B,
  allocated ~0.4 s after discovery's beacon scan starts, so after MESH ON, in the space just
  past the block, and kept after the scan stops (ram-refactor.md on #1741). TLSF then files the hole
  one size class down. That is train 437's kiosk failure: the lamp stopped listening after a
  visitor until it rebooted (#1741 fixes that case).
- **Pausing.** Discovery frees its block whenever a phone connects and takes it again
  afterwards, so every connection is one more chance of the two costs above.

Every LED costs about 31 B on one channel (3 render + 19.125 store + 9 transmit since #1716),
so each 1 KB of headroom is about 33 LEDs. A lamp crosses the limit at a few hundred LEDs
(section 2), and the user sees an LED count turn into "can't join a mesh".

## 2. Measured

`mesh_reform_heap --sweep` (added by this PR), one rig-5 C6 on main's meshdev image. For each
LED count: set it, restart (the LED buffers are sized at boot), wait 20 s for discovery's boot
attempt and first retry, then read the heap idle and with the app's session open.

| LEDs | LED buffers (logged) | Boot heap before them | Mesh | Free | Largest block | Lowest free | Free without the mesh |
|---|---:|---:|---|---:|---:|---:|---:|
| 300 (512 minimum buffers) | 16,144 | 164,672 | listening | 41,416 | 25,076 | 35,700 | ~96,500 |
| 480 (512 minimum buffers) | 16,144 | 164,672 | listening | 40,820 | 24,052 | 35,104 | ~95,900 |
| 560 | 17,640 | 164,420 | listening | 39,320 | 22,516 | 33,596 | ~94,400 |
| 600 | 18,884 | 164,420 | listening | 38,052 | 22,004 | 32,336 | ~93,200 |
| 1024 | 32,080 | 164,420 | **waiting for room** ("needs 55104 and 96064") | 83,472 | 67,572 | 75,924 | 83,472 |
| 1024+1024 | 63,952 | 164,420 | **waiting for room** ("no block in one piece", largest 35,828) | 51,548 | 35,828 | 43,772 | 51,548 |

"Free without the mesh" for a listening lamp is its free heap plus the 55,116 B allocation.
Evidence: the run's serial logs and `results.json` (rig-5 reservation 264f9d53266b34d2, 2026-12-26), attached to the PR.

What the rows say:
- **On demand, a lamp listens after boot up to ~600 LEDs, but only the boot attempt is that
  lenient.** Every retry (after a phone, a visitor or MESH OFF) needs 96,064 B free. That is
  only met at the 512-LED minimum buffers (~96,500), so from ~520 LEDs up a lamp that has
  paused once may not listen again until it reboots.
- **1024 is 12.6 KB short on demand** (83,472 free against 96,064); **1024+1024 is 44.4 KB
  short**, and its largest block (35,828) is too small for the block at any free total.
- The boot heap is 164,420 B, 2,156 B below `boot_heap_budget.json`'s 2026-12-22 calibration:
  main has grown since. Each LED costs 31.1 B on one channel (logged: 600 → 1024 adds 13,196 B).

## 3. What would have to fit

If the block is **reserved at boot** (taken before the LED buffers are sized, and never freed),
it competes with the LED buffers for the boot heap, and the runtime reserve and floor that the
boot already keeps cover the phone and the TLS session. The rule becomes:

    boot heap  >=  LED buffers  +  mesh block  +  mesh runtime  +  kRuntimeHeapReserve  +  kHeapFloor
    164,420        31 B/LED        55,284         ~2,048           60,416                  24,576

"Mesh runtime" is what the mesh allocates after ON. **The 2 KB is an estimate.** For a lamp in
no mesh, MESH ON costs the block and nothing measurable after it (free 97,476 before ON,
42,444 after: 55,032 B against the 55,116 B allocation, a5eee on #1741). What a member adds is
not measured yet: topic and uniform state (#1622, only on a lamp that uses topics), gateway
sessions, the blob and transfer buffers, and `on()`'s transient copy of the persisted state.
Step 1 measures it with the heap census (`--//firmware/player_app:heap_census_enabled`) before
and after a join in a member HITL test (`mesh_agent_tools` or `mesh_app_e2e`).

The boot heap is the sweep's (164,420 B before the LED buffers) and the LED buffers are as
logged.

| LEDs | LED buffers | Room after reserve + floor | Mesh block + runtime | **Short by** |
|---|---:|---:|---:|---:|
| 300 (512 minimum buffers) | 16,144 | 63,284 | 57,332 | fits (+5,952) |
| 600 | 18,884 | 60,544 | 57,332 | fits (+3,212) |
| 1024 | 32,080 | 47,348 | 57,332 | **9,984** |
| 1024+1024 | 63,952 | 15,476 | 57,332 | **41,856** |

So reserving at boot alone lets a single channel keep its mesh up to ~700 LEDs, always, where
on demand gives ~600 after boot and ~520 after the first pause. More important than the ~180
LEDs, the lamp never has to find 55 KB in one piece again. The rest is 10.0 KB at 1024 and
41.9 KB at 1024+1024, and sections 4 and 5 are where that comes from.

## 4. Options

Bytes are what the option saves against section 3's need, at 1024 / 1024+1024 LEDs.

### 4.1 The mesh's own memory

**Mesh state layout** (probe on fe1f13d174, `offset_of!` per field on the riscv32 target; a
gap includes any private field rustc placed after it):

| Piece | Bytes | What it is |
|---|---:|---|
| `stack.node.net` (`NetOf<200>`) | 9,136 | swarm routing tables and packet queues for the 200 B payload |
| `stack.node.backhaul` (`WithIp`) | 6,480 | Wi-Fi P2P 5,112 (TX queue 4, RX queue 8, `last_data`, ranging 1,248, 8 neighbours 896) + IP leg 1,368 |
| `stack.node.guard` (`MeshSecurity`) | 1,296 | replay windows per member |
| `stack.fanout` (and private fields after it) | 5,144 | relay fan-out, `R = 16` |
| `stack.time` | 2,712 | time sync, 8 peers |
| `stack.membership` | 1,888 | |
| `stack.neighbours` | 1,544 | 8 |
| `stack.gw_nearby`, `nearby`, `nearby_meshes` | 2,000 | |
| `stack` rest (sessions, rekey, gateway, dist, wall, blobs, ...) | 4,664 | |
| **`stack` total** | **34,864** | |
| `gw` (player gateway) | 1,744 | |
| `scratch` | 1,024 | |
| `log` | 1,024 | console log staging |
| `test_rx` + `test` | 928 | the mesh test job (6 peers) |
| `xfer` | 512 | gateway transfer chunk |
| rest of the wrapper | 656 | |
| **`Mesh` total** | **40,752** | |

| # | Option | Saves | Risk | Notes |
|---|---|---:|---|---|
| M1 | **Reserve the block at boot, never free it** | the 40 KB headroom (section 3), all fragmentation | low–med | `led_store_begin` takes the block first and sizes the LEDs from what is left; `board.max_leds` falls to match. No pause on a phone connect, no re-allocation, no TLSF-class or scan-memory neighbour hazard. The mesh still turns ON and OFF logically; only the memory stays. Cost: a lamp that never uses a mesh holds the block too, but every lamp in no mesh listens anyway (show mode), so it already wants the block whenever it can get it. |
| M2 | **Create on a boot-time stack, tick on a measured stack** | ~6,144 (14,336 → 8,192) | med | The peak is `create`, not the tick: `create_stack_used` reads 10,294–10,772 B across the reform logs; one tick high-water mark reads 5,480 B (a lamp in no mesh). With M1, `create` runs at boot, when the heap is plentiful, on a temporary 14 KB stack that is painted, logged (`create_stack_used`, as `on()` does now) and freed before the LED buffers are sized, so its size costs nothing permanent. `ns_mesh_create` builds the state in place in the block, so nothing points into that stack (main already relies on it: `on()` repaints the stack right after create). The block keeps a tick stack sized from the measured member peak plus margin. A stack overflow is a crash, so this needs the high-water gate in section 6 on a member under load (relay, catch-up, rekey, topics) before the size is cut. The tick stack is not only the tick's: session crypto (`crypto_on_stack`: a grant's ECDSA verify, an ECDH, with MbedTLS's ROM frames) and the staged FX load (`main.cpp` runs `lm_fx_staged_apply` through `lm_mesh_on_tick_stack`) run on it too, so the measured peak must include a rekey, a join's grant verify and an effect share landing on the member. |
| M3 | **Diagnostics out of the product block** | ~2,500 | low | `test_rx`/`test` (928) only in the meshdev image; `log` (1,024) shared with `scratch`, or drained without staging; `xfer` (512) into `scratch`. |
| M4 | **Queue and table depths from measurement** | ~2,000–4,000 | med | `NetOf<200>`'s queues, Wi-Fi P2P's RX queue (8 slots of ~290 B), `fanout`'s `R = 16`, `time`'s 8 peers. Each needs the depth it actually reaches under load (counters on the mesh dashboard) before it is cut: too shallow drops packets under load, and a member that drops is the opposite of "just works". |
| M5 | Share the block with the BLE central's memory (today's pause, made deliberate) | 0 at the worst moment | high | Rejected: it is the on-demand design again, with its fragmentation. |
| M6 | A small "listen-only" mesh (~6–8 KB) that grows to the full block on join | listening only | med | Rejected as the goal: listening without the room to join just moves the message from "can't listen" to "can't join". |
| M7 | Smaller headroom (34 KB) | 6,144 | — | Rejected: breached the floor on hardware (mesh-led-heap.md §3, on #1688). M1 removes the headroom properly. |

**What M1 has to keep working.**
- **Big TLS records.** #1108's 16 KB record loans need 16,749 B in one piece plus
  `kBigReserve` (8 KB). With the block held from boot, step 2's gate checks the *largest free
  block* after the LED buffers are sized, not only the total free.
- **A phone connecting.** Today discovery pauses so a central's connection (~9.7 KB at once)
  and the app's setup fit above the floor. With the block held there is no pause: those
  states have to fit in `kRuntimeHeapReserve`, which is measured from exactly that kind of
  state (an Improv re-provision at 1024+1024, 58,820 B). Step 2's gate runs a first Improv
  provisioning and a kiosk visit with the block held and fails under the floor.
- **MESH OFF.** It stays logical: the tick is stopped and its stack idle, and the memory stays
  reserved. `create` doesn't run again, so a MESH OFF then MESH ON keeps the persisted
  membership exactly as today.

M2 + M3 shrink the need by about 8.6 KB beyond M1's own gain: 1.3 KB short of 1024 LEDs on
one channel. M4 or L2 closes it (section 5).

### 4.2 LED buffers after #1716

| # | Option | Saves (1024 / 2048) | Risk | Notes |
|---|---|---:|---|---|
| L1 | #1716 1x transmit buffer on a single channel (**landed**) | 9,216 / 0 | — | already in section 3's numbers |
| L2 | Store packing (ram-refactor.md C9): positions 3×F24 → 3×u16, topology F24 → u16 | 5,120 / 10,240 | med | decode is on the per-LED path; fx_bench A/B must be flat |
| L3 | PARLIO streaming (ram-refactor.md C10, mesh-led-heap.md §4) | ~5,000 / ~8,200 | high | the Bug A class (a late refill latches the strip). Only if nothing else closes the gap. |

### 4.3 The rest of the C6 (ram-refactor.md, D-940)

ram-refactor.md's cuts raise the boot heap for everything, and the mesh at 1024+1024 is the
"further ≈ 53 KB goal" that plan names (§2.3). This plan does not duplicate them; it relies on
them for 1024+1024:

| Cut | Bytes | Risk | Status |
|---|---:|---|---|
| C4 log ring 8 → 4 KB | 4,452 | med | planned (R1) |
| C6 cold vendor IRAM → flash | 8,000–12,000 | med | planned (R2) |
| C8 RX ring 16 → 10 slots + MAC filter | 10,200 | med–high | planned (R2) |
| C11 vendor Wi-Fi init out | ≈ 50,000 | high | decided (D-929, C5 port M7) |

## 5. Order

Each step is its own PR with a HITL gate, and each keeps every lamp that listens today
listening.

| Step | What | 1024 single | 1024+1024 | User-visible |
|---|---|---|---|---|
| 0 | **#1741** (a5eee): the block on a TLSF class boundary, so a freed block comes back | — | — | no more "stuck not listening after a visitor" |
| 1 | **M3** diagnostics out of the block, the **M2 high-water gate** (measure only: the tick's painted peak on a member under load) and the **member's mesh runtime** (heap census before and after a join) | short 7.5 KB | short 39.4 KB | none |
| 2 | **M1 reserve at boot**: `led_store_begin` takes the block before the LED buffers when the lamp would still have its configured LEDs; otherwise today's on-demand path stays | keeps its mesh to ~780 | on demand | lamps up to ~780 LEDs never lose listening after a pause |
| 3 | **M2** create at boot, tick stack from step 1's measurement (busy member peak with crypto and a staged FX load, and the static bound) | short ~1.3 KB (fits to ~980) | short ~33 KB | none for most lamps |
| 4 | **M4** depths from measurement, **L2** store packing | **fits, +6–8 KB margin** | short ~19–21 KB | every single-channel lamp listens, joins, is controlled |
| 5 | **ram-refactor C4 + C8 + C6** (≈ 4.5 + 10.2 + 8–12 = 23–27 KB), as separate PRs | — | **fits** (+2–8 KB) | 1024+1024 listens, joins, is controlled |
| 6 | **Delete the limit**: the on-demand path, discovery's pause, `kBleConnect`/`kAfterOn`, `MESH ON`'s floor and `force`, `MeshState.listen.too_many_leds`/`max_leds`, the app's message and "Join anyway" | — | — | #1688's message is gone |

Step 6 waits for step 5 because the goal includes 1024+1024. Between steps 4 and 5, only a
lamp with more than about 1,024 LEDs in total can still see #1688's message.

## 6. Gates

- **Boot budget with the mesh.** `boot_heap_budget_test` gets the mesh block as a term: at
  the largest config the image offers, `boot heap ≥ LEDs + block + mesh runtime + reserve +
  floor`. A PR that grows the mesh state or a static then fails at build time with the
  bytes, instead of a user's lamp failing to listen. It replaces the 64 B ledger rule in
  `mesh_ffi.rs` (the hand-kept `BLOCK_MAX`) with the real budget.
- **Tick high-water.** The painted tick-stack peak goes on the `[mesh]` stats line and the
  dashboard; a HITL member-under-load test fails above (stack − 1 KB). "Under load" covers
  everything that runs on that stack, not only the tick: relay and catch-up, session crypto
  (a rekey, a join's grant verify and ECDH) and a staged effect share being applied
  (`lm_fx_staged_apply`). A static bound (`stack_bound_test`'s call graph from
  `stack_fn_trampoline`) is taken alongside, and step 3 sizes the stack from the larger
  of the two plus margin.
- **Every lamp joins.** `mesh_reform_heap --sweep` grows assertions: at 300, 600, 1024 and
  1024+1024, the lamp listens within 20 s of boot, joins over the app's flow, takes a control,
  and its minimum free heap stays above the floor through a phone connect, a kiosk visit and
  a rejoin. It joins the scheduled HITL lane at step 3 (single channel) and step 5 (two).

## 7. Decisions (D-966, 2026-12-26)

1. **The block is held from power-on (M1): yes, on one condition.** Nothing a lamp can do
   today gets worse: the same maximum LEDs, map and effect sizes, 16 KB TLS records, first
   phone setup, kiosk visits and OTA. The boot-budget gate (section 6) proves it per LED
   count before step 2 lands. A lamp where holding the block would cost any of those keeps
   the on-demand path until a later step makes the room.
2. **1024+1024 may keep #1688's message until step 5, and there is no lower LED cap.** Step 5
   follows step 4 directly, with **C4 + C8 + C6**, not C11. Agreed with the #1741 author:
   - C11 (the vendor Wi-Fi init out) is the end state and removes the most code, but it has
     no owner or schedule: on the C5 it is the port's M7 after M4, and on the C6 it would be its
     own project. It must also replace the mesh's channel moves (`esp_wifi_set_channel`), the
     boot's AP scan, and the vendor Wi-Fi/BLE coexistence. Nobody has measured what BLE
     setup, kiosk visits and the mesh's BLE leg do without that coexistence. Waiting for it
     would leave 1024+1024 with the message for an unknown time.
   - Of the vendor-independent options, C4 + C8 + C6 leaves the least code: C4 shrinks a
     buffer and adds a counter, C6 is linker placement (function by function, each with a hit
     profile), C8 is a MAC filter plus receive-window flow control. The alternative, C4 + C8 +
     L3, needs ~23 KB too, but L3 is a new streaming LED driver with Bug A's failure mode.
   - C6's conditions (from #266, where `pm.o` carried a function provisioning calls with the
     cache off): the hit profile only picks candidates. Each moved function must pass a
     static call-graph check, a gate next to `stack_bound_test`: no flash-resident callee is
     reachable from any ISR or IRAM-attributed root (Wi-Fi/BLE ISRs and vendor callbacks, the
     heap and its census shims, anything reachable during a flash write or erase, flash
     auto-suspend windows included). Move function by function, and a whole object only
     where the check clears all of it. Each PR runs a HITL gate over the cache-off paths
     (a first Improv provisioning, an OTA write plus littlefs writes under a BLE link, a kiosk
     visit) and shows its bytes before and after.
   - When C11 lands later, it deletes C6's placements and possibly C8's filter along with the
     vendor path. Its coexistence question gets measured first.

How it is built: small PRs in section 5's order, each working on its own, each showing the
measured bytes before and after. Step 3's smaller tick stack needs a measured peak from a
busy member (relaying, an OTA tunnel, crypto, 8 neighbours), not an idle lamp, plus the
static stack bound this repo requires (`stack_bound_test`).

Until step 2 lands: from about 520 LEDs, a lamp that has paused once (a phone connected, a
kiosk visit, MESH OFF) may not listen again until it restarts.
