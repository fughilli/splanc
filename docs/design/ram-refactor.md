# RAM refactor: one player on the ESP32-C6 and the ESP32-C5 at 1024+1024 LEDs

Owner decision D-940 (2026-12-21): cut RAM use significantly. The target is one player app
that runs on the C6 and on the C5 at 1024+1024 LEDs, with no loss of C6 effect capacity or
frame rate. Needs: UN-6 (predictable performance on constrained hardware) and UN-7 (stable
under memory pressure). The design principle is "budgets are proven": every cut here is
measured, and a CI gate holds the gain.

This doc is the plan and the running budget. Each cut PR updates §7 with its measured delta.
The C5 port ([netstack-c5-port.md](netstack-c5-port.md), §5a) uses this doc as the source of truth
for RAM.

## 1. What has to fit

`led_store_begin` sizes the LED buffers from the heap that is free at boot. A board is
offered 1024+1024 only when

    boot heap  >=  LED buffers(2048)  +  kRuntimeHeapReserve  +  kHeapFloor
                   63,800                63,488                  24,576      = 151,864 B

The **boot heap** is all SRAM minus everything static (IRAM code, `.data`, `.bss`, RTC
no-init) minus what IDF, FreeRTOS and setup() allocate before the LED buffers.
`kRuntimeHeapReserve` is the heap the running board takes after boot: the radios, the
netstack, a TLS session, a loaded map and an effect. It is a measured number with margin.
`kHeapFloor` is what must stay free at the worst moment.

A cut helps C5 fit in one of three ways:

1. **Static or pre-LED heap** (raises the boot heap on both chips, byte for byte).
2. **Runtime peak** (lowers what `kRuntimeHeapReserve` has to cover). This only counts if
   the bytes leave the **worst reachable state**, not just a typical one.
3. **Per-LED bytes** (shrinks the 63,800 B of LED buffers at 2048).

Rule for counting a cut: moving a buffer from `.bss` to the heap is worth nothing if the
buffer is live in the worst state. It raises the boot heap and the runtime peak by the same
amount. PR-38 (BLE and wss coexist) makes almost everything live at once in the worst state.
That is why the 2026-10 activity-union design saved only about 1 KB
([memory-regions.md](memory-regions.md)). Every candidate below states its bytes against
the worst state.

## 2. Measured budget (C6, main @ 4cb3f7a89)

The sources are the RAM attribution snapshot of main (`pi/hitl/observability/ram`, the
dashboard's newest commit, 96ee8635) and a HITL run of the same code plus a `[heap] steps`
line. The run was `//pi/hitl/harness:led_capacity --improv` on hitl-rig-5 c6-70ceb4 on
2026-12-21: Improv provisioning, a 1024+1024 resize reboot, a 2048-LED map and topology,
the plasma effect, and three fresh wss handshakes. Logs are in §9.

### 2.1 Static SRAM

| Region | Bytes | Biggest owners |
| --- | ---: | --- |
| `.iram0.text` | 101,040 | libble_app 22,076 · libfreertos 14,320 · libpp 11,574 · libesp_hw_support 10,560 · libspi_flash 8,568 · libhal 5,662 · libphy 4,600 · libbt 3,238 · newlib 2,744 · `lm_fx_shade` 2,296 |
| `.dram0.data` | 19,384 | linker padding / literals 6,460 · libpp 3,193 · player FFI 1,801 · libesp_hw_support 1,553 |
| `.dram0.bss` | 212,400 | player FFI 74,615 · netstack Rust (`wifi_sta_ffi`) 47,557 · netstack C++ 33,328 · `main.cpp` 24,816 · libnet80211 10,101 · BLE host 5,428 |
| RTC (LP SRAM, heap on the C6 player) | 3,376 | devlog keep store 3,096 |
| **Total static** | **336,200** | |

The biggest single statics:

| Symbol | Bytes | What it is | Live in |
| --- | ---: | --- | --- |
| `wifi_sta_ffi::RX` | 27,524 | netstack RX ring, 16 × 1,700 B DMA slots | always (joined) |
| `FX_ARENA` | 24,576 | effect buffers + per-LED memo cache, both decks | effect |
| `ARENA_MEM` | 12,288 | topology geometry (J/S/V arrays) | map |
| `DECK_A` | 11,676 | deck A: .fxb 4,096 + VM 5,120 + morph state | effect |
| `FX_AUX` | 11,676 | union: deck B, or the video delta buffer | crossfade or video |
| `g_small_mem` | 10,240 | TLS handshake TLSF region (peak use 7,020–7,880) | wss |
| `Log()::instance` | 8,548 | log ring, 8 KB | always |
| `wifi_sta_ffi::TX` | 6,916 | TX ring, 4 slots | joined |
| `g_slot_mem` | 6,912 | TLS record slot (1 session) | wss |
| `wifi_sta_ffi::TCPS` | 6,340 | TCP connection slot | wss |
| `g_sess` | 6,236 | mbedTLS session context | wss |
| `wifi_sta_ffi::RX_SIDE` | 6,160 | RX side queue while loopTask stalls | joined |
| `render_stack` | 5,376 | render task stack (static) | always |
| `g_cnxMgr` (libnet80211) | 5,160 | vendor connection manager | always |
| `ble_ffi::IMPROV_SVC` | 4,192 | Improv GATT service | BLE |
| netstack scratch (`g_rxf`, `g_rx_pt`, `g_txf`, `tx_l2 enc`) | 6,542 | frame staging | joined |

### 2.2 Boot heap, step by step

The firmware now logs the free heap as each `boot_step` starts (`[heap] steps`, added in
R0). These are the bytes each step took on the provisioned 1024+1024 boot:

| Step | Free at start | Took | What |
| --- | ---: | ---: | --- |
| raw heap regions | ≈ 204,400 | | HP SRAM above `_heap_start` (119,200) + the reclaimed ROM/loader region (72,176) + LP SRAM above the RTC statics (13,048) |
| before `setup()` | | ≈ 44,600 | IDF/FreeRTOS startup, the Arduino loopTask stack (12 KB), the esp_timer task, … (breakdown: §2.2.1) |
| `setup()` entered | 159,816 | 1,252 | console + log drain task |
| OTA boot | 158,564 | 108 | |
| **LED buffers** (`led_store_begin`, then `ws2812_init`) | 158,456 (the logged boot heap, 158,348, is read inside `led_store_begin`) | 45,452 + 14,860 | `leds`, `FX_LED_TOPO`, `FX_LED_POS`, `FX_LED_MAPPED`, then the PARLIO frame buffer: 60,312 B measured against the 63,800 B that `led_buffer_bytes` budgets |
| player init | 98,144 | 324 | |
| littlefs restore | 97,820 | 1,780 | mount + replay |
| colour/clock/identity/hw config/sensors | 96,040 | 392 | |
| **BLE** (`improv_ble_begin`) | 95,648 | **24,136** | vendor controller pools, LL task, host |
| TLS identity | 71,512 | 1,580 | device key + cert |
| **Wi-Fi** (`netstack_setup`) | 69,932 | **27,280** | `esp_wifi_init` + start + the default event loop take 33,808 at the vendor boot scan (36,124 free). The event loop is deleted after the scan: 28,100 B of vendor Wi-Fi stays resident (41,832 free). |
| tasks (render/xmit are static) | 42,652 | ≈ 0 | |
| boot done | 42,656 | | largest block 24,564 |
| loaded (map + effect + 3 handshakes) | min **32,500** | 10,156 | join, DHCP, wss session, map, effect |

Runtime draw after the LED buffers on this run: 158,348 − 63,800 − 32,500 = **62,048 B**.
That matches `kRuntimeHeapReserve` (63,488). Of it, the vendor radios are 51,416 B
(BLE 24,136 + Wi-Fi 27,280), 83 % of the reserve.

#### 2.2.1 Before setup()

A heap walk at `setup()` entry (measurement-only image, rig-5 c6-70dba8, 2026-12-22; blocks
of 192 B and up, with their headers) matched to the task list (`uxTaskGetSystemState`
stack bases) and the tasks' lowest high-water marks over the whole run (19 status lines:
boot, 1024+1024 under load, 3 TLS reconnects, an Improv re-provision):

| Block | Bytes | Peak use | Note |
| --- | ---: | ---: | --- |
| Arduino `loopTask` stack | 12,300 | 8,876 | ours, sized by `stack_bound_test` |
| `esp_timer` task stack | 8,716 | 408 | **C1**: 2,048 is enough |
| `main` task stack | 4,620 | | IDF's app_main; freed when it returns (gone at boot done), so it is not in the boot heap |
| `IDLE` stack | 2,316 | 232 | created static from `vApplicationGetIdleTaskMemory` |
| `Tmr Svc` stack | 2,060 | 260 | created static (`vApplicationGetTimerTaskMemory`) |
| 5 TCBs | 1,800 | | 360 B each |
| 3 other blocks | 1,316 | | |
| **walked** | **32,688** | | |
| not walked | ≈ 12,000 | | blocks under 192 B, heap-region and TLSF overhead; the raw-heap figure itself is ± a few KB |

The radio tasks come up later, in `setup()`, from the runtime heap: `wifi` (6,656 B stack,
1,936 used) and `ble_ll_task` (5,120 B, 944 used). Both, and `esp_timer`, go through
`xTaskCreatePinnedToCore` (`esp_timer_init` and the radio OS adapters' `task_create`
wrappers), which a link-time wrap can resize: C1.

### 2.3 Runtime worst states

| State | LEDs | Min free | Runtime draw | Source |
| --- | ---: | ---: | ---: | --- |
| provisioned rejoin, wss, map, effect, 3 handshakes | 2048 | 32,500 | 62,048 | this run |
| Improv provisioning (central connected) + first handshake, unconfigured (0+0) first boot | 512 | 20,200–22,792 | ≈ 120,000 | two runs. Not an unprovisioned-state cost: see the finding below. |
| Improv **re-provision at 2048** + first handshake | 2048 | **28,080** | **63,876** | `led_capacity --improv --reprovision`, rig-5 c6-70dba8, PASS (measurement image, boot heap 155,756). The heaviest state measured at 2048: 1,828 B below the loaded min of the same run (29,908), and 388 B over `kRuntimeHeapReserve`. The floor still held (+3,504). |
| mesh active (`_meshdev` lane, CI) | small | 24,000–27,900 | — | ram-runtime dataset, 2026-12-21 |
| CI corpus, `esp32c6_netstack` lane (2048 configured) | 2048 | 7,032–21,112 | — | ram-runtime dataset; includes the by-design heap borrows of #1108 |

**Finding: the unconfigured boot's extra ≈ 48 KB is mesh discovery.** The re-provision run
settles the 2048 case (above): a configured 1024+1024 lamp re-provisioned over Improv stays
above the floor. The low heap of the first boot is something else. That boot runs
unconfigured (no LED counts stored, so the default 512), and its `[heap] steps` line (R0)
puts the difference in one step:

| `netstack_setup` (step 16 → 17) | free after the vendor scan | boot done | took |
| --- | ---: | ---: | ---: |
| configured 1024+1024 | 41,832 | 42,656 (40,060 at step 17) | 27,280 |
| unconfigured 0+0 | 83,160 (CI corpus, 6 boots) | 34,644 | **80,336** |

Discovery is behind it (`mesh_glue.h` `discover()`, mesh-discovery-invite.md §5). A
fixture in no mesh turns the mesh on to listen for one to join, but only if the heap has
the room: one 53,040 B block (`ns_mesh_size` + the tick stack) plus `kDiscoverHeadroom`
(16 KB). On every configured 2048 boot the log says so: `[mesh] discovery: off (boot;
largest free block 22004, free 40060; needs 53040 and 69424)`. At 512 LEDs it fits, so
the block is taken and held. This is opportunistic by design, so it is not a worst-state
cost, and a fresh C5 (≈ 21.6 KB boot heap) would just skip it.

Two consequences, neither a cut:

- `kDiscoverHeadroom` (16 KB) is below `kHeapFloor` (24 KB). The first Improv provisioning
  of a new lamp, with discovery listening, dips to 20,200 B free (largest block 7,796).
  That is under the floor the LED sizing promises the rest of the firmware. Filed as
  #1360 and fixed by #1367, stacked on C2. The dip turned out to be the central's
  connection itself (≈ 9.7 KB at once, before any loop pass). So the headroom is now floor +
  connect + setup = 40 KB, and discovery pauses, freeing its block, while a central is
  connected. A loaded_tls gate fails a first provisioning under 24 KB; on the stack it reads
  37,584. Default lamps keep discovery only with the RAM cuts below it (≈ 103 KB vs 94,000 B).
- **The freed block must come back in one piece (#1741).** A pause frees the block, and the
  resume asks for the same size. The heap files a free block under the size class its size
  falls in, but searches from the class above the request (TLSF, 1 KiB classes at 32–64 KiB).
  A freed block that isn't on a class start therefore can't serve its own size if anything
  takes the space right after it. On main the block was 55,104 B (55,116 B with the heap's
  poisoning words, below the 55,296 B class): the freed hole read "largest free block
  54260", and discovery stayed off through every retry (train 1226-437; 1.19.5 the same at
  54,640 B). #1741 sizes the whole allocation to a class start (`mesh_block_class.h`, the
  tick's mutex in the pad), so the hole serves the same request whatever lands next to it.
  - What lands next to it, named with a local diagnostic build on the board that stuck: the
    BLE controller's scan memory (76 B, task ble_ll, `r_ble_lll_scan_alloc_memory` via
    `r_ble_lll_mmgmt_alloc_sch`). Discovery starts its beacon scan right after MESH ON, and
    the controller allocates this about 0.4 s later, in the space just after the block. The
    next central stops the scan, but the controller keeps the memory, so freeing the block
    leaves it pinning the hole's end. It is the vendor blob's memory: we can't free it, and
    it is allocated asynchronously, so ordering the scan before MESH ON can't place it
    reliably. Hence the fix is our block's size, not its neighbour.
  - Inferred, not proven: the controller replaces that memory at the next scan start. That
    fits cycles whose hole had no neighbour after a scan restart, and 1.19.5 recovering only
    sometimes after another visitor. A lamp whose discovery keeps declining never restarts
    the scan, so without #1741 it can stay off until a restart.
- A 1024+1024 fixture can't run the mesh at all: the block needs 53 KB more than the
  worst state leaves. The C5 target is the single-fixture player (D-940). Fitting a mesh
  at 2048 too would be a further ≈ 53 KB goal, and the cuts below count toward it as well.

## 3. Candidate cuts

Bytes are at 1024+1024, counted against the worst state (§1). "Boot" cuts raise the boot
heap. "Peak" cuts lower the runtime draw (and with it `kRuntimeHeapReserve`). "LED" cuts
shrink the per-LED buffers. Effort: S = days, M = a week, L = several weeks, XL = a project.

Ranked by bytes per unit of effort:

| # | Cut | Bytes | Kind | Effort | Risk | Evidence / what decides it |
| --- | --- | ---: | --- | --- | --- | --- |
| C1 | **Vendor task stacks**: wrap `xTaskCreatePinnedToCore` and give `esp_timer`, `wifi` and `ble_ll_task` measured stacks (≥ 1.5 × peak + 1 KB, host-tested), reported on the `[stack]` line | **11,776**: 6,656 boot + 5,120 peak | boot + peak | S | low–med | §2.2.1: 8,704 → 2,048 (408 used), 6,656 → 4,096 (1,936), 5,120 → 2,560 (944). IDLE/Tmr Svc are created static: not this wrap. |
| C2 | **kRuntimeHeapReserve from measurement**: the reserve becomes the max measured draw plus a stated margin, per chip, from the HITL gate (§6) instead of a hand-rounded constant | 0 now; it banks every peak cut after (C1's 5,120 first) | need | S | low | the re-provision state draws 63,876, 388 over the 63,488 set (§2.3), so there is nothing to take today |
| C3 | **TLS handshake region** 10,240 → 9,216 | 1,024 | boot | S | low | peak `tls=` 7,020–7,884 over the CI corpus, plus the region's own TLSF control block. The shared-heap fallback (`fb=`) catches an overflow, but at the worst moment, so keep ≥ 1 KB of slack. |
| C4 | **Log ring** 8 KB → 4 KB with a drop counter | 4,452 | boot | S | med | the drop counter is in R0. First run: fill peak 2,813 / 8,192, 0 drops over 19 samples, including the heap-walk burst at boot. Cut once the CI lanes show the same. |
| C5 | **`tx_l2` encrypt in place** (the SW-CCMP fallback's 1,700 B output buffer) | 1,700 | boot | S–M | med | the path only runs before the HW key is installed: a host test drives it |
| C6 | **Cold vendor IRAM → flash**: the vendor Wi-Fi TX/RX path (libpp/libnet80211 `PERF` set, ≈ 12.4 KB) no longer runs per frame, because the netstack owns RX/TX | 8–12 K | boot | M | med | needs a hit profile (JTAG PC sampling) and a flash-write stress run. #266 moved `pm.o` once and hung provisioning, so move function by function. |
| C7 | **Heap floor from a fragmentation audit**: `kHeapFloor` 24 KB → 16 KB once the largest post-boot request is bounded (TLS records are in their region since #272; `big=` 6,818) | 8,192 | need | M | med (UN-7) | the CI corpus min-free + largest-block distribution; `[heap] alloc FAILED` counts must be zero outside the #1108 borrows. **The floor is what pays for #1108's 16 KB record loans**: loaded_tls on the C1 image borrowed 16,749 B (`big=16749`, min 47,304 → 37,504), and a loan needs that much contiguous plus `kBigReserve` (8 KB) left, ≈ 24.7 KB. At a 16 KB floor a tight chip would refuse 16 KB records (`BIG mode=graceful`) instead. So C7 is a trade (16 KB-record support vs 8 KB of LEDs/C5 headroom), measured with loaded_tls's big phase, not a free cut. |
| C8 | **RX ring 16 → 10 slots** with MAC-level filtering of other BSSs' frames, and TCP receive-window flow control so in-flight data fits the ring | 10,200 (+3 K side queue) | boot | M–L | med–high | 5 % of 5-s CI samples reach 16/16 (`ring_full`), almost all junk heads during TLS crypto (`head=` histogram). Shrinking without the filter = drops. |
| C9 | **Per-LED store packing**: `FX_LED_POS` 3 × F24 → 3 × u16 fixed point in the map's bounding box (9 → 6 B), `FX_LED_TOPO` `s`/`dist` F24 → u16 (10 → 8 B) | 10,240 | LED | M | med (frame time) | decode is on the per-LED path on a soft-float core. fx_bench A/B must be flat. Put the decoded values in the memo cache where the compiler already treats them as LED-invariant. |
| C10 | **PARLIO frame streaming**: encode into two ping-pong DMA buffers (≈ 2 × 2 KB) instead of the whole frame (9 B/LED) | ≈ 14,400 | LED | L | high | the Bug A failure class (a refill misses its deadline during a flash write). Flash auto-suspend (D-459) keeps the cache on during writes, but only on suspend-capable flash. Gate: `flash_render_netstack` 0 late frames + the LA timing gate. |
| C11 | **Drop the vendor Wi-Fi init** (C5 port M7 option 2): keep `esp_phy_enable` and the channel calls, reproduce `wifi_hw_start`'s register effects, never call `esp_wifi_init` | ≈ 27 K heap + ≈ 15 K .bss/.data + ≈ 10 K IRAM | boot | XL | high | owner decision (M7). The C5 M1 measured `esp_wifi_init` at 32,796 B of heap on the C5. |
| C12 | **BLE controller from flash** (`CONFIG_BT_CTRL_RUN_IN_FLASH_ONLY`, or strip the IRAM interrupt flag with a `--wrap` on boards with flash auto-suspend) | ≈ 20–25 K | boot | L | high | 14,182 B of libble_app is an IRAM-safe ISR closure (IRAM audit). Needs a lib rebuild or the wrap. BLE events can be missed during a flash write. |
| C13 | **BLE controller off when not in use**: release it once provisioned with wss up and no central, and re-arm on LAN loss, a button or a touch (the FUG-71 pattern) | 24,136 heap + host buffers when idle | peak | M | high | **conflicts with PR-38** (BLE and wss coexist) and the BLE player transport. Needs an owner decision to change the requirement. Not planned without one. |
| C14 | Topology geometry `ARENA_MEM` sized exactly per upload | 0 worst / ≈ 8 K typical | — | S | low | a typical scan takes about 4.1 KB, but the cap (`map_too_large`) still needs 12 KB live |
| C15 | Improv buffers (`IMPROV_SVC`, `s_rbuf`, `s_ring`) allocated per central | 0 worst / 8.6 K typical | — | S | low | the worst state has an Improv central connected |
| C16 | FX arenas (`FX_ARENA`, `DECK_A`, `FX_AUX`) sized to the loaded program | 0 worst | — | M | — | worst case = the effect capacity, which the C6 must keep. Not planned. |

Not cut: the TLS record slot and session (#272/#1187 already single-session), the effect
capacity (D-940 keeps it), and the `leds` render buffer (3 B/LED, removing it loses
render/transmit overlap).

Sums toward the 138.5 KB:

| Group | Cuts | Bytes |
| --- | --- | ---: |
| Low-risk boot + need | C1–C5 | ≈ 16–20 K |
| Medium structural | C6–C9 | ≈ 40–44 K |
| LED streaming | C10 | ≈ 14 K |
| **Without the vendor/owner items** | C1–C10 | **≈ 70–78 K** |
| Vendor Wi-Fi (owner decision M7) | C11 | ≈ 50 K |
| BLE controller from flash | C12 | ≈ 20–25 K |
| **Everything above** | C1–C12 | **≈ 140–153 K** |

**So the C5 fits only with C11 (the vendor Wi-Fi), or with C12 plus C13.** C1–C10 alone
leave the C5 about 60 KB short, which is about 1,920 LEDs fewer: roughly 0+128 instead of
1024+1024. C11 is the C5 port's M7, and D-929 already approved it (§8). The path is
C1–C10, then C11 + C12, with C13 held back unless that is still short.

## 4. Milestones

Every row ends with a gate that pins it (§6). Bytes are cumulative C6 boot-heap headroom
for 1024+1024 (positive = room). The C5 column is the projected gap until M4 of the C5 port
links a C5 player. From then on it is measured.

| Milestone | Cuts | C6 headroom | C5 gap | Gate that proves it |
| --- | --- | ---: | ---: | --- |
| R0 (now) | instrumentation + gates | 6,484 | −130,300 | boot_heap_budget ratchet, `[heap] steps` on the dashboard, `led_capacity --reprovision` |
| R1 | C1–C5 | ≈ 24 K | ≈ −112 K | ratchet; stack_bound for the wrapped vendor tasks; HITL loaded_tls |
| R2 | C6, C7, C8 | ≈ 50 K | ≈ −86 K | ratchet; fx_bench_jit_netstack A/B; flash_render_netstack 0 late; wss/video throughput (video_latency_netstack) |
| R3 | C9, C10 | ≈ 75 K | ≈ −62 K | fx_bench A/B flat; LA timing; flash_render 0 late at 2048 |
| R4 | C5 player links (C5 port M4) | — | measured | the C5 calibration in boot_heap_budget_test |
| R5 | C11 (+ C12) after the owner decision | ≈ 125–150 K | ≥ +8 K | the C5's `led_capacity --reprovision` at 1024+1024 PASS on a rig-4 C5 |

Spare C6 headroom has no use until the C5 fits. The C6 keeps its 2048 LED cap and effect
capacity. The headroom shows up as more free heap under load (UN-7).

## 5. Execution rules for each cut PR

- The RAM delta from `publish.py --compare` (the attribution tool) in the PR body, with the
  symbols that moved.
- Host tests for the code it touches, and every `//firmware/player_app:all` gate
  (boot_heap_budget, data_bss, stack_bound, envelope_size, layout).
- Anything on the render or network path: HITL `fx_bench_jit_netstack`,
  `flash_render_netstack` (0 late frames) and `loaded_tls` on real C6 DUTs, with the DUT
  serial logs attached. No frame-time change beyond the fx_bench noise band, and effects keep
  running throughout.
- It raises `min_headroom` in `boot_heap_budget.json` to its new headroom minus 512 B, so the
  gain can't be given back silently.

## 6. Gates

What exists: `boot_heap_budget_test` (an ELF prediction of the boot heap, exact to the byte
against HITL), `data_bss_test` (no sparse statics in `.data`), `stack_bound_test` (static
stack bounds) and `//firmware/sysmode:reachability_test` (the modelled worst live set).

What this plan adds:

1. **Ratchet** (R0). `boot_heap_budget.json`'s `min_headroom` is raised by every cut PR.
   A later PR that eats the margin fails with the symbols that grew. Giving bytes back is
   possible, but it is a reviewed edit of that number.
2. **Per-step heap on the dashboard** (R0). The `[heap] steps` line is parsed by
   `runtime.py`, so the BLE, Wi-Fi and pre-setup costs are tracked per main commit and a
   vendor or IDF change that grows one shows up as a step.
3. **Worst-state HITL gate** (R0). `led_capacity --improv --reprovision --heap-floor N`:
   the max-config board re-provisioned over Improv, the heaviest state found so far (§2.3).
   It joins the HITL lane once the floor is set from its own measurement.
4. **Reserve from measurement** (R1, C2). A host test reads the recorded worst-state draw
   (a JSON next to `boot_heap_budget.json`, refreshed by the HITL gate) and fails when
   `kRuntimeHeapReserve` is below it, or more than a stated margin above it.
5. **C5 calibration** (R4). A second calibration block for the C5 player image. The same
   test then gates both chips.

## 7. Running total

| PR | Cut | C6 boot heap | Δ | C5 gap |
| --- | --- | ---: | ---: | ---: |
| main @ 4cb3f7a89 | baseline | 158,348 | | −130,300 |
| #1343 | R0 instrumentation | 158,268 | −80 | −130,380 |
| #1345 | C5 `tx_l2` in place | 159,964 | +1,696 | −128,684 |
| #1347 | C3 TLS small region 9 KB | 160,988 | +1,024 | −127,660 |
| #1351 | C1 vendor task stacks | 167,804 (measured) | +6,656 boot, −5,056 peak draw | −121,004 |
| #1356 | C2 reserve 62 → 59 KB from the measured draw | need −3,072 | +3,072 | −117,932 |

Boot heap = the predicted boot heap of each image (`boot_heap_budget_test`, calibrated to
HITL). The C5 gap moves by the same bytes: every cut here is in code both chips share.

## 8. Owner decisions

1. **C11, vendor Wi-Fi out: decided.** The owner settled it in D-929 (the C5 port): "We
   don't want the vendor wifi radio path in the product. Their memory management is
   abysmal." C11 is that port's M7, so it is done together with the C5 netstack work and
   tracked on its PRs. It lands in the R5 slot after C1–C10, or earlier if its pieces turn
   out independent of the remaining cuts. Its RAM (≈ 50 KB on both chips) is counted in §7
   when it merges.
2. **C13, BLE controller residency vs PR-38: not asked.** The plan is (a): keep PR-38 and
   fit through C11 + C12. C13 goes to the desk as a decision only if R4/R5 measure the C5
   still short after C11 + C12.
3. **If the C5 is still short after that**, a lower LED cap on the C5 is the fallback. That
   is a product decision, and it is asked only with the R5 numbers in hand.

Filed elsewhere: the mesh discovery headroom finding (§2.3) is #1360, fixed by #1367.

## 9. Evidence

- Static attribution: release `ram-data`, `ram-state.json.gz`, commit 96ee8635.
- HITL: `led_capacity --improv` on hitl-rig-5 c6-70ceb4, PASS, `[heap] steps` line, DUT log
  attached to the R0 PR.
- HITL: `led_capacity --improv --reprovision` on hitl-rig-5 c6-70dba8 (2026-12-22, PASS),
  measurement-only image with a heap walk and task list at `setup()` entry and boot done
  plus a per-status-line task high-water line (not committed): §2.2.1, §2.3, C1.
- CI history: `ram-runtime.json` (53 HITL runs with a `tls_peak`, max 7,928): C3.
- HITL: a 0+0 boot of the same measurement image (`--erase-fs`, two boots): `[mesh] ok on
  block=53040`, free 87,808 → 34,644 across `on()`, and one 53,052 B used block in the boot-done
  heap walk. This attributes the unconfigured boot's ≈ 48 KB (§2.3).
- CI corpus: the `hitl-serial-logs` artifact of HITL run 50712319728 (71 DUT logs): RX ring
  high-water, `ring_full`, side queue, `tls=` peak.
