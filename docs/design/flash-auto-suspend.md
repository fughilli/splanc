# Flash auto-suspend: flash writes never stall the render task

Desk D-459 (follow-up to D-323, "NO BLIPPING"); requirement PR-41 (with PR-40) / user need UN-9.

## Problem

The prebuilt ESP-IDF libraries (arduino-esp32 3.3.10, IDF v5.5.4) are built without
`CONFIG_SPI_FLASH_AUTO_SUSPEND`. Every flash erase or program then runs with the cache
disabled: no code runs from flash, so every task stops, the render task too, until the
operation ends. A 4 KiB sector erase on the C6's flash takes tens of milliseconds, and a
littlefs write (temp file, fsync, rename; sometimes a metadata compaction) can need
several. On hitl-rig-1 (#594, r4-r8) a fixture's first membership write (116-129 ms)
dropped one frame every time (a 21-37 ms render interval against 12.5 ms). The effect
store, map uploads, keypoints, color correction and NVS settings all write the same way.

## What changed

The flash controller of the ESP32-C6 can suspend an erase or program by itself when the
cache needs the flash, and resume it afterwards ("auto-suspend"). IDF switches it on with
`CONFIG_SPI_FLASH_AUTO_SUSPEND`, and then takes a mutex for SPI1 operations instead of
disabling the cache. In IDF v5.5.4 that switch touches two places:

- `spi_flash_os_func_app.c`: the SPI1 lock (cache-disabling, or a mutex with the cache on);
- `esp_flash_spi_init.c`: the host's suspend flags and `esp_flash_suspend_cmd_init()`.

Rebuilding the whole SDK for one option would mean taking over the arduino-esp32 lib-builder.
Instead, `firmware/player_app/flash_suspend/spi_flash_os_func_app.c` is IDF's file with the
lock mode chosen at run time, linked ahead of the prebuilt `libspi_flash.a` member (the
player links with `--allow-multiple-definition`, so the first definition wins), plus
`lm_flash_auto_suspend_enable()`. `setup()` calls that first thing. It:

1. checks the chip (ESP32-C6 >= v0.2, as `esp_flash_suspend_cmd_init()` does) and the flash:
   JEDEC manufacturer 0x46 (XMC), the in-package flash of the ESP32-C6FH4 on the rigs and the
   lamps, for which IDF's generic driver reports `SPI_FLASH_CHIP_CAP_SUSPEND`;
2. inside a stock (cache-disabled) operation, sets the host's auto-suspend and auto-resume
   flags (tSUS 50 µs, IDF's default) and runs the chip driver's `sus_setup`;
3. switches the SPI1 lock to the mutex. Every later operation's `device_config` programs
   the controller for auto-suspend.

Any other flash or chip keeps the stock behaviour (the boot line says why):
`[flash] auto-suspend on jedec=464016` or `off (flash not supported) jedec=...`.

Each littlefs write is timed in the log (`[fs] wrote <path> <bytes> B us=<µs>`), and the
render task reports late frames (`[late]`, #594).

## One pause per stretch of drawing (#867, the C6 player)

With the controller resuming the erase after every read, each cache miss of the drawing task
costs about 55 µs, and one frame has hundreds: a frame of 8 ms took 35 to 50 ms when it was
drawn during an erase. Nearly every save that erased a used block showed one gap of 50 to 110 ms
between two LED outputs. Fewer misses (the cache lock, link order) only move that number.

`lm_one_pause.c` keeps the automatic pause and drops the automatic resume. The first miss pauses
the erase; every later one finds the flash readable at once. The task that waits for the erase
resumes it the next time it runs, so after everything more urgent. That was 28 pauses per erase
instead of about 600, and the frame takes 9 ms again.

- **When is an erase done?** A paused chip also reports BUSY = 0, so BUSY alone would call a
  paused erase finished. The wait looks at the controller's pause flag, BUSY, the chip's own SUS
  bit, BUSY and the pause flag again. `lm_pause_test` walks through every order of a pause and a
  resume between those five looks.
- **It always ends.** After 60 ms of paused time in one erase the 1 kHz tick interrupt goes back
  to the automatic resume for the rest of it. Most saves of an effect reach that, and their
  erases take up to about 100 ms; with an effect that never stops drawing the longest was 292 ms.
- **Waits.** The flash's own table (SFDP) asks for 512 µs between a resume and the next pause, its
  data sheet for 22 µs after a pause. The controller is set to 800 µs and 25 µs.
- **A restart during a pause.** The flash isn't reset with the chip and stays paused. The
  second-stage bootloader, the same file in every published C6 package, resumes it and waits until
  it is idle before any program starts. Files stay whole: littlefs only erases blocks no file uses.
- **Only the C6 player.** The updater, the C3 and the P4 are unchanged. The method needs the
  waiting and the drawing task on one core.
- **A new ESP-IDF** stops the build in `lm_one_pause.c`: the wait has to be compared with the
  vendor's again.

`save_freeze_netstack` is the board test: 42 effect changes on storage whose blank blocks were
filled first.

## What runs while the flash can't be read (#2109)

Whenever auto-suspend is off (a flash it doesn't support, a chip below v0.2, or the switch-on
itself), every flash operation suspends the cache. Interrupts that are allowed then (tick
hooks, handlers allocated with `ESP_INTR_FLAG_IRAM`) still run, so nothing they reach may lie
in flash.

- **The clock check** (`cw::tick_hook`, clock_watch.h, #815) runs from flash. It used to test
  `spi_flash_cache_enabled()`, which stays set while a flash operation has the cache
  suspended. The fetch faulted, and so did the panic handler after it. On rig boards,
  the first start after a fresh flash with auto-suspend still off fell back to the update
  loader 7 times in 8. The hook now reads the cache's bus-shut bits
  (`EXTMEM_L1_CACHE_CTRL`, #1372). With that, 8 of 8 fresh starts stayed up.
- **`cache_off_iram_test`** checks the linked image. From the cache-off windows, the
  panic stubs, every registered tick hook and the listed IRAM interrupt handlers, every call
  must stay in IRAM or ROM, with no flash constant. The only exception is a flash call made
  after reading that cache register (`GUARDED`).
- **The panic handler proper lies in flash** (`CONFIG_ESP_PANIC_HANDLER_IRAM` is off in the
  prebuilt SDK; turning it on would cost about 4.5 KB of internal RAM). `panic_nest.c` wraps
  the vector's two IRAM stubs (`--wrap`). The first entry notes `mepc`, `mcause` and `mtval`
  in loader-kept RTC memory and hands over to the stock handler. An entry while that handler
  runs means it faulted, so the chip resets at once, as a panic. The next start logs
  `[panic] last panic: mcause= mepc= mtval=`. That note found #2109. #2012 (a rare death
  at the switch-on, about 1 start in 300) is not reproduced: holding the switch-on window
  open for 20 ms with the tick firing does not fail. The note will catch its next occurrence.

## Handlers that write under the player mutex

The render task holds the player mutex for each frame, and a message handler holds it while
`lm_player_handle` runs. The keypoint and effect-store hooks write their files from inside
it, so the render task waited out the whole littlefs write: flash auto-suspend keeps code
running during an erase, but not a task blocked on a lock. Now those writes and removals
are queued (data copied to the heap, reads of a queued path served from the queue) and done
by the littlefs writer task (below). The store's space check reads littlefs usage measured
after the last write and the map's size read ahead with the record headers, never a
filesystem access under the mutex.

## Writes off loopTask (ctrldrop C13)

Auto-suspend keeps other tasks running while the flash erases, but the task doing a littlefs
write does nothing else until it ends, and that was loopTask: the task that services the
netstack, the wss session and the mesh. A write takes 15-40 ms, 110-230 ms when littlefs
compacts a metadata pair (most of it littlefs reading the flash back: ~2,000-2,900 reads),
and loopTask then ran the usage walk (`esp_littlefs_info`, another littlefs read-back) on
the next message. Measured with `//pi/hitl/harness:flash_loopgap_netstack` (a 60 Hz
app-style drag with effect changes and commit bursts; the firmware's 5 s `[net]
loop_gap_max` windows), every window with an fx.pb / fx_sel.pb write had a loop gap of
21-230 ms, half of them over 60 ms; windows without one stayed under ~40 ms.

Now the control link's writes (`fs_write_async` / `fs_persist_effect`: fx.pb on any deck-A
effect change, the coalesced fx_sel.pb, the keypoint and effect-store files) go to a queue
(`fs_write_queue.h`, host-tested) that a writer task does:

- latest wins per path, and ops reach the flash in the order of their last update (a new
  fx.pb, then the old selection's removal);
- a read of a queued path (`fs_open`) is served from the queue, so a get after a set sees the
  set; with no heap for the copy the read fails rather than return the older file;
- a synchronous write or removal of a queued path supersedes the queued op;
- a planned reboot (`esp_restart`: OTA hand-off, rename, reboot request) drains the queue in a
  shutdown handler; the color-correction save drains it too, because its LUT scan reads the
  whole partition through the cache;
- the writer runs at priority 2 (below loopTask and everything serving the network) and
  exists only while there is something to write (a 3 KiB heap stack; static bound 2,096 B,
  `stack_bound.json` "fsw"), and does the usage walk after its writes;
- while the writer exists, loopTask stays one below render even with a wss session up (it
  otherwise round-robins with render, #371). The erase or program the writer started stays
  pending in the flash while it waits, and every cache miss suspends it: loopTask passes
  taking turns with a frame (and evicting its code) stretched ~1.5 ms frames to 15-18 ms, a
  late frame in every littlefs compaction (`flash_render_netstack`, 3/3 runs; one such
  frame: render 8.3 ms of CPU, loopTask 4.1 ms, xmit 1.5 ms). Below render, a due frame
  takes the CPU at once and loopTask serves the network in render's sleeps: no late frame
  through 330-510 ms compactions, loop gaps unchanged;
- static RAM: the old in-handler deferred queue (336 B) is gone: .bss -296 B.

Other writers (the map, the TLS identity, mesh state and counters, kiosk, power, loops) stay
synchronous: they are rare, or must be on the flash before they are used.

## Nothing read from flash under the lock

The keypoint save looks for its slot and lists the slots by opening every
`kp_<effect>.<n>` file (`kp_find`, `kp_list_reply`), and the store reads all 8 record
headers for a listing or a lookup: 30-70 ms of littlefs reads with the mutex held
(`handle_max` in the `[net]` line). Those files are now read before the mutex is taken
(`fs_prefetch`: the effect's key needs the mutex only for a moment, `lm_kp_key`, no flash),
onto the heap for that message, and the read hook serves them from there. Littlefs writes,
the deferred flush and the read-ahead run below the render task: a write is mostly CPU around
the flash operations (up to ~200 ms with a compaction), which at render's priority took turns
with frames. `handle_max` is now ~4 ms.

The flash's JEDEC id and whether auto-suspend is on are in welcome.features and the agent
manifest: `flash_464016_suspend_on`.

## Verification

- `//pi/hitl/harness:flash_render_netstack` (tagged `hitl`): stores and deletes effects,
  uploads a 512-LED map and back, commits uniforms, saves keypoints, changes color
  correction and renames the device while an effect renders. It fails on any late frame
  in any of those phases, and on a flash with auto-suspend off (D-648: never a SKIP). `--allow-no-suspend` runs
  it against an image without auto-suspend (the A/B baseline).
- `mesh_join_admin` is strict again: late frames next to a membership write fail
  (`--allow-flash-late` relaxes it).

## Results (hitl-rig-1, C6FH4, JEDEC 464016)

| | without auto-suspend | with auto-suspend |
| --- | --- | --- |
| `mesh_join_admin`, late frames at a fixture's first membership write (116-129 ms) | 1 per fixture, 21-37 ms intervals (#594 r4-r8: 5/5 runs) | 0 (3 runs, strict gate: PASS) |
| `flash_render` map phase (2 writes, 35-46 ms) | 0 | 0 (3 runs) |
| `flash_render` settings phase (5 writes, 17-50 ms) | 0 | 0 (3 runs) |
| `flash_render` effect store (4 stores + 1 delete) | 8 late, worst 43 ms | 0 (3 runs, with the read-ahead below) |
| `flash_render` keypoints (3 saves) | 4 late, worst 77 ms | 0 (3 runs, with the read-ahead below) |

Short writes are a string of short cache-disabled operations, each shorter than the slack in
a frame, so the map and settings writers did not drop frames before either; what auto-suspend
removes is the long stall (an erase plus a littlefs compaction, 100+ ms), which hit the
membership writes every time. `flash_render`'s gated phases therefore guard against a
regression rather than reproduce the old hitch; `mesh_join_admin` (strict) is the A/B.

## Limits

- A cache miss during an erase waits for the suspend (tSUS, ~50 µs) and the read; the
  erase takes longer by that much per miss. One miss is not close to a frame; a frame whose
  code keeps missing is (see "Code layout").
- Code must not read a flash region while it is being erased or programmed (its contents are
  undefined until the operation ends). Nothing in the player reads littlefs blocks through
  the cache except the color-correction LUT's mmap, which points at the live record (never
  erased while in use).
- The OTA loader keeps the stock lock (it renders nothing).

## Code layout

The render task's per-frame flash code has to stay put in the flash cache (32 KB, 4-way: an
8 KB period). #674 (schedules) grew main.cpp by 556 B ahead of `render_task` and nothing else
in the frame; on two rig C6s (c6-71226c, c6-711f48) flash_render_netstack then failed every
run: 3 late frames (38-44 ms) in each long effect-store write (a littlefs compaction, 223 ms
instead of ~190 ms) and 1 in the keypoint one, schedule_fire_netstack 1-2. Same boards, same
code, only the address of what follows `render_task` moved by a never-executed pad:

| image | c6-71226c | c6-711f48 |
| --- | --- | --- |
| #674 as built | FAIL (38969 us) | FAIL (38353 us) |
| + 402 B pad after render_task | PASS | PASS |
| + 8186 B pad (the same 8 KB phase as the original) | (bench skip) | FAIL (44398 us) |
| #673 (the parent) | PASS | PASS |

A third board (c6-10ffcc) passed every variant. The cause was in the linker placement:
`render_once` is inlined into `render_task` (-O2, one caller), so the `flash-first` pin of
`.text._ZL11render_oncev` named no section and the frame's 4 KB body floated with main.cpp's
link order. `esp32c6_iram_to_flash.txt` now pins `render_task`, the transmit task and the
Rust per-frame entry points (`lm_sched_apply`, `lm_power_frame`, `lm_clock_observe`,
`lm_tex_present`, `lm_fx_clock`, the fps / fxdbg / osc hooks) in the flash-first block, and
the block starts after `_instruction_reserved_start` (the MMU driver's start of mapped text;
the larger block placed ahead of it pushed that past the first 64 KB page and the image
boot-looped on a cache error).

### Pinning is not enough: the pad test

Text pins keep the frame's own code at fixed addresses, but its cost still moves with link
layout. #815 added 280 B of strings to main.cpp's rodata and 1.9 KB of text, and fx_bench's
sweep16, empty and sweep256 each moved by a constant 4-6 k cycles per frame, while
`lm_fx_update`, `lm_map_led`, `ledmapper_fx_vm::run` and `render_task` stayed at identical
addresses in both images. A never-called pad of the same size (1,922 B text + 280 B rodata,
appended to main.cpp) reproduces it on demand: on main it moves a 16-LED frame by 13 %.

Pinning more did not fix it. The first version of #920 pinned the whole fx_vm crate's rodata
(jump tables, LUTs) at the start of `.flash.rodata`; sweeps of that block's offset (0 to
7 KB in 1 KB steps), and pinning the netstack and transmit path too (74 KB of text), still
moved by 1-5 k cycles under the pad. The frame's lines are at fixed addresses; what moves
is everything else, and that decides which of them survive the 33 ms between frames
(netstack, Wi-Fi, BLE and the loop task run there and evict them).

### Cache lock

So the render task locks the frame's working set into the cache instead (`cache_lock.h`,
`main.cpp` `fx_cache_lock_*`, C6 netstack player; `-DLM_NO_FX_CACHE_LOCK` turns it off).
After each change to what renders (an effect load, a clear, a JIT toggle: the autoscaler's
`FPS_GEN`, read through `lm_fx_render_gen`):

1. 8 frames run unlocked; their minimum cycle count is `u`.
2. The next frame starts with `Cache_Invalidate_ICache_All` and ends by locking every line
   of `.flash.text` and `.flash.rodata`. The hardware only locks resident lines, so the lock
   holds exactly what that one frame touched, wherever the linker put it. The two passes
   cost about 110 k cycles (0.7 ms), once per load.
3. 8 frames run locked; their minimum is `l`. The lock stays if `l <= u`. Otherwise the
   task unlocks and tries again, up to 3 times, then runs unlocked until the next load. A
   kept lock is re-probed if frames run at more than 1.5x `l` for 8 frames in a row.

The probe is not optional. The first prototype locked blindly every 64 frames, and when a
higher-priority task (Wi-Fi) preempted the relock frame its lines were locked too, whole
cache sets filled up, and sweep256 rose from 315 k to 388 k and sinM from 3.0 M to 7.3 M
cycles. The probe catches that; sinM (a 19 ms frame) is the effect it still often declines,
at no cost (it then runs exactly as unlocked). A narrower lock of only the frame's own
pinned block (64 KB of text, 16 KB of rodata) did not help: the pad still moved sweep16 by
10 %.

**The lock registers.** ESP-IDF has no cache-lock API on the C6; the ROM's
`Cache_Lock_Addr` / `Cache_Unlock_Addr` exist but the header says not to call them, so
`cache_lock.h` does what they do, from the rev0 ROM's disassembly (`Cache_Lock_Addr` →
`Cache_Op_Addr` → `Cache_Lock_ICache_Items`), on EXTMEM (0x600C8000):

| step | register | value |
| --- | --- | --- |
| 1 | `L1_CACHE_LOCK_ADDR` (0x90) | start address (line-aligned) |
| 2 | `L1_CACHE_LOCK_MAP` (0x8C) | 0x3f (every cache level; bit 4 is the L1) |
| 3 | `L1_CACHE_LOCK_SIZE` (0x94) | bytes, low 16 bits (upper half kept) |
| 4 | `L1_CACHE_LOCK_CTRL` (0x88) | `|= LOCK_ENA` (bit 0), or `UNLOCK_ENA` (bit 1) to unlock |
| 5 | `L1_CACHE_LOCK_CTRL` | spin until `LOCK_DONE` (bit 2) reads 1 |

`Cache_Op_Addr` splits a range at 1 MB boundaries and the size field is 16 bits, so the ROM
call silently truncates any piece over 64 KB; `cache_lock.h` issues 32 KB pieces. The
ROM also rejects ranges outside cache-mapped flash (0x42000000 + 16 MB at 64 KB pages), and
so does `lock_range`. `cache_lock_test` checks the register sequence against a fake EXTMEM,
the line alignment and splitting, and the probe policy. On hardware the copy behaves as the
ROM call did: sweep16 20,729 against 21,305, both pad-stable (table below).

**Measured.** All options on one board (c6-86ff9c, rig-4), each image with and without the
pad, fx_bench window minima (interpreter / JIT):

| option | sweep16 | + pad | pad shift | empty | sweep256 | memory |
| --- | --- | --- | --- | --- | --- | --- |
| main (df6b6d1eb) | 37,488 / 37,526 | 42,185 / 42,591 | +12.5 / +13.5 % | 147.4 k | 331.4 k | - |
| fx_vm rodata pinned (#920's first version) | 37,432 / 37,852 | 42,361 / 42,459 | +13.2 / +12.2 % | - | - | 0 |
| frame + netstack/xmit pinned | 36,159 / 36,159 | 40,364 / 40,192 | +11.6 / +11.2 % | 146.0 k | 331.1 k | 0 |
| frame path in IRAM (render task, lm_fx_update, map, VM frame entry points) | 24,966 / 24,966 | 25,904 / 25,508 | +3.8 / +2.2 % | 133.4 k | 314.6 k | 9,856 B IRAM (boot heap) |
| ...plus the interpreter (`run`) | 19,919 / 19,806 | - | - | 130.1 k | 311.6 k | 44,272 B IRAM |
| cache lock, ROM call | 21,305 / 21,177 | 21,594 / 21,594 | +1.4 / +2.0 % | 131.7 k | 314.8 k | 0 |
| cache lock, `cache_lock.h` (this design) | 21,319 / 21,055 | 21,037 / 21,456 | -1.3 / +1.9 % | 131.6 k | 314.6 k | 0 |

The lock is also what makes the frame fast: about 40 % of a short frame's cost was
re-fetching its own lines after the between-frame code evicted them. IRAM gets most of the
same effect, but every byte comes out of the boot heap (34 KB free at boot; 31 B per LED of
capacity), and the interpreter alone is 34 KB. IRAM is the fallback if the lock ever has to
go.

HITL soak of the lock (C6 netstack, lock enabled, ROM-call version):

| gate | what it exercises | result |
| --- | --- | --- |
| flash_render_netstack | littlefs saves while rendering | PASS |
| effect_store_netstack | effect store writes | PASS |
| ota_gate | OTA download, verify, switch, rollback | PASS |
| led_capture_jit_netstack | JIT code in IRAM + icache sync; LED output bit-identical to the interpreter | PASS |
| loaded_tls_netstack | TLS under load | PASS |
| ble_player_e2e_netstack | BLE transport | PASS |
| wifi_cadence --gate | Wi-Fi scans and rejoins under a heavy effect | cadence PASS; the policy step's offline-boot evidence line was dropped by a direct Serial write (#954), the radio stayed off |

### The frame's rodata

The text pins and the cache lock left the frame's read-only data to link order. The fx_vm
interpreter reads its jump table (`run`'s match, 804 B) once per opcode and the SIN/EXP LUTs
per call, for every LED of every frame, and they sat behind every other object's rodata.
#1543 (mesh topics) added 2.5 KB of rodata ahead of them (console strings, topic tables) and
moved the jump table by 968 B. No new code ran on the frame. On two rig-5 C6s
flash_render_netstack then dropped frames in the long littlefs writes (a 0.5-0.9 s
compaction) in every run, and the cache lock held a worse working set. The last column is
the lock probe's locked frame during the writes, in cycles:

| image | runs failed | worst render interval | lock probe in a write |
| --- | --- | --- | --- |
| main (471f90d29) | 0 of 2 | 15.5-17.5 ms | 344 k, kept |
| #1543 as built | 5 of 5 (3 CI, 2 bench) | 20.1-33.0 ms | 353-448 k, retried or rejected |
| #1543, cold paths moved out of `publish` | 4 of 4 | 22.1-29.7 ms | 353-409 k |
| #1543, text block at main's addresses | 3 of 4 | 16.0-23.5 ms | 344-397 k |
| #1543 + fx_vm rodata pinned first | 0 of 6 | 15.0-16.3 ms | 336-341 k, kept |
| main + fx_vm rodata pinned first | 0 of 2 | 15.0-15.2 ms | 338 k, kept |

The bench runs used c6-ca3a70 and c6-70c6bc (rig-5), each image on both boards.

At 80 fps a frame is late past 18.75 ms. With the text block back at main's addresses the
gate still failed on c6-70c6bc. Once the rodata was pinned too, both images behaved like main
and kept the lock at the first probe. `esp32c6_iram_to_flash.txt` therefore has a
`rodata-first:` rule: the fx_vm object's rodata opens `.flash.rodata`, so its address no
longer depends on the app. The same change pins `uniform_pool::apply_frame` and
`fx_advance_morph`. LLVM emits both as `.text.unlikely.*`, and `lm_fx_update` reaches them
with a far call (auipc + jalr) that `frame_path_pinned_test` cannot see, so they floated with
the cold code. `apply_frame` runs every frame, even if all it does is return.

### Layout-independent lock

Pinning the frame's rodata did not end it. After #1543 merged (ada75c45), main failed
flash_render_netstack in about half of its CI attempts: trains 1225-363 and 1225-364 failed
their first attempt, and 1225-365 (#1557 alone) failed all three. It was always the
effect-store phase. In every failed run the lock had held a worse working set. The first
probe of the run kept a lock whose locked frame cost 153-156 k cycles, against 131 k in
every passing run:

| train | board | first lock `l` | result |
| --- | --- | --- | --- |
| 1225-363 | c6-86ff9c | 155,976 | FAIL (27.9 ms) |
| 1225-363 | c6-877188 | 131,233 | PASS |
| 1225-364 | c6-11f914 | 156,334 | FAIL (27.7 ms) |
| 1225-364 | c6-711130 | 131,169 | PASS |
| 1225-365 | c6-711f48 | 153,044 | FAIL (30.8 ms) |
| 1225-365 | c6-70c6bc | 152,872 | FAIL (24.8 ms) |
| 1225-365 | c6-70c6bc | 153,096 | FAIL (32.4 ms) |

The image was not the cause. #1557 moved nothing the frame uses: main (e555db3c) and main +
#1557 have every pinned function and the pinned rodata at the same addresses, and #1557 only
adds 530 B of text elsewhere. Nor was the board: c6-70c6bc failed twice in CI with the bad
lock and passed on the bench with the good one, and the same main image kept the good lock
on some runs and the bad one on others. The difference is what shared the CPU with the
relock frame. While a wss client is connected, the loop task runs at render's priority and
the two round-robin on every tick (`loop_priority_follow_data_plane`). Mid-frame the loop runs
the netstack whenever its RX ring has work. When such a pass landed inside the relock frame,
the frame's lines were evicted by the netstack's lines, and the lock kept the netstack's
lines instead. That lock still beat the unlocked frame (`l <= u`), so the probe kept it. In
the long littlefs writes, each frame then missed the lines the lock had lost, and frames
came late. A bench run of main with the relock frame's cycles logged showed the same thing:
`l=159430 r=204547`, FAIL. Two runs of the same image with the good lock (131,107) passed.

The fix has two parts.

1. **The relock frame runs above every task** (`fx_cache_lock_begin`/`_end`: priority
   `configMAX_PRIORITIES - 1` for that one frame, about 1.3 ms per render generation;
   interrupts still run). The lock then holds what one frame touches and nothing else,
   whatever the network is doing. `[cachelock]` also logs the relock frame's cycles (`r=`).
2. **Everything the locked frame touches is pinned**, so the set of lines the lock holds,
   and the cache sets they fall in, do not depend on the rest of the image:
   - `iram_to_flash.py` adds a derived `rodata-first` statement: the jump and switch tables
     of every function pinned `flash-first` (`.rodata.<fn>`, `.rodata.unlikely.<fn>`,
     `.rodata..Lswitch.table.<fn>`). Pinning a function's code now pins its tables;
     `fx_vm::comp_store_num`'s and `uniform_pool::apply_frame`'s had floated.
   - The strip encoder's tables (`kSamples`, `kSpread`: 1.5 KB read per LED byte) are pinned
     too, and so is `core::slice::copy_from_slice`, a far call from fx_vm's compound stores.
   - `frame_path_pinned_test` now follows far calls (auipc + jalr), and checks the frame's
     rodata. Any table a pinned function indexes must lie before `_lm_rodata_pinned_end`,
     the marker the linker script now emits after the pins. Strings, panic Locations and data
     that only feeds a COLD call are not tables. On main it fails, with the two
     `copy_from_slice` callees and the unpinned tables; with this change it passes.

Main's own merge run on e555db3c then failed flash_render_netstack on all three attempts
(c6-877188 twice, c6-fa0324; effect_store 2, 3 and 2 late frames, worst 25.5, 26.0 and
33.4 ms).

On those two boards, flash_render_netstack passed 4 of 4 runs of the fix and 4 of 4 of main.
Every run kept a good lock (l about 131 k), so these runs could not tell the two builds apart.

### Confirmed relocks

flash_render meets a disturbed relock only by luck, so `relock_force_netstack` forces one. It
loads an effect on deck B (runtime only, no flash write) to start a new render generation,
which makes the Prober relock. In half the iterations it also floods the wss connection with
small requests for 600 ms. Each kept lock is then read from the serial log. With deck B
loaded, a good lock probes at about 143 k cycles. Bad locks, l above 150 k, per 61 kept locks
on c6-877188:

| image | flooded | quiet |
| --- | --- | --- |
| main (e555db3c) | 9 | 43 |
| top-priority relock frame (#1628) | 1 | 1 |

The boost removed most bad locks, but not all of them. The one left in each run had a slow
relock frame (r about 237 k cycles against a median of 205 k) even at the top priority, so
something still ran inside that frame: an interrupt, or a task at the same priority. A
timing threshold such as "r above X" or "l above the best seen" depends on the program and
the image, and it cannot judge the first relock of a generation. The Prober instead
**confirms**: it keeps a lock only when it probes within 1/40 (2.5%, of the best `l` so far)
of an earlier relock in the same generation. Any earlier relock counts, not only the best:
a best can come from a probe window of lighter frames rather than a better lock, and the
two relocks that agree need not be next to each other (relock_force, train 1226-435, gen
39: 146.6 k, a light 140.1 k, then 144.3 k). A relock frame locks that frame's own working set, which is a
fixed size for a given program and image, so two undisturbed relocks agree closely: within 1.8% even with the netstack flooded, while
the bad locks probed 7-20% slower.
A disturbed relock holds fewer of the frame's lines and probes several % slower. A lock that
does not agree is dropped and the Prober relocks again after the kProbe locked frames. That
allows at most kTries = 4 relock frames per generation, each about 1.3-1.5 ms at the top
priority and at least 8 frames apart: worst case about 6 ms of boosted time per generation,
spread over at least 36 frames. Usually there are 2 relocks per generation. If the last try
is faster than unlocked but never agreed, it is kept as before and logged `keep-last`. The
log line also carries `best=` and `redone=` (locks relocked because they did not agree).

**Two are not enough for a light effect (#2404).** Some relocks catch a worse set of lines even
when nothing disturbs them. In `relock_force_netstack` a good lock probes at 140 k and a bad one at
153 k. One board, one hold, images in turn: 15 of 338 relocks were bad as shipped, 11 of 325 with
interrupts off from the end of the frame to the lock, and 13 of 255 with interrupts off for the
whole relock frame. The relock frame of a bad one takes no longer (`r`), and the bad costs are a
few fixed levels, so two bad relocks can agree. How often it happens depends on the image: 1-3 % of
the relocks on main, with 0-3 bad locks kept per run of 100; 8 % and 3-7 on train 1229-629.

So the best of several is a good lock. A light effect (unlocked frame at most `kBoostMaxCycles`)
relocks at least `kConfirm` = 7 times and keeps a lock that is within 1/40 of the best once
`kMatches` = 4 earlier relocks agree with it. A best seen only once may come from lighter frames; it
is outvoted when `kOutvote` = 6 relocks agree with the slower one. A best that another relock agrees
with is the cost of a real lock and cannot be outvoted, also not after a lone lighter one became the best;
the good lock itself may outvote that one. There are at most `kLightTries` = 16 relock
frames, or `kBestTries` = 24 once two relocks agreed on the best: about 20 or 32 ms of boosted time,
in single frames at least 8 frames apart; usually 7 to 9. If none agreed by then, the last lock is
kept if it is faster than unlocked. If none of the first `kRejectTries` = 8 is faster than unlocked,
it stops there. A heavy effect keeps the two-relock rule.

The first version of this rule (four relocks, one other agreeing) was sized for 8 % bad relocks. On
30 December 26-29 % were bad (trains 1230-654 and 655, four boards), and 2 of the 4 runs kept a bad
lock, 5 % slow. Each relock was still independent of the one before. Drawn from those runs' costs,
that rule keeps a bad lock in 0.48 % of the generations, the second version (at least 5 relocks, 3
agreeing, 6 to outvote any best, at most 16) in 0.05 %, for 5.9 relocks on average instead of 4.4.

The second version on a board (c6-70c6bc, one hold, the image shifted by 1, 2, 4 and 6 KB): 20 to 35 % of the relocks
were bad, 26 % over all four, and none of 347 kept locks. The old rule, applied to the same relocks,
keeps 2 bad ones. The relock frame is as long as before (median 203 k cycles, worst 237.5 k; before
237.2 k). A lock is kept a median of 1.2 s after the first relock's result instead of 0.8 to 1.0 s,
at worst after 2.6 s instead of 1.6 s; in between the effect runs locked, except for the relock
frames.

**Bad relocks can come in a row.** On 31 December (train 1231-716) `relock_force` kept one bad lock on
each of three boards, 5 to 9 % slow. In two of them good relocks came first and agreed (four at 139 to
142 k; two at 140.6 k), then 7 and 8 bad ones followed, and six of those outvoted the good ones. In the
third the first five were all bad and three agreed. So relocks are not always independent, and a
count alone does not help against a long row. That is why a best with a second relock behind it can no
longer be outvoted, and why a lock now needs 7 relocks and 4 that agree. What makes bad relocks
follow each other is not known. A row of 7 bad ones at the start of a generation can still pass; the
recheck below is for that.

**A kept lock is rechecked.** `kRecheckFrames` = 240 frames after a light effect's lock was kept,
in a quiet stretch with no flash write in progress, one more relock frame runs. As fast as the old
lock: done. Faster by more than 1/40: the old one was bad, and is now repaired (`recheck-repaired`
in the log). Slower: this relock was a bad one, and the recheck runs again in the next quiet
stretch, 4 times at most; then the generation is probed afresh. There are two rechecks per
generation, the second 2400 frames after the first.

**The boost is capped to light frames.** The serial logs from #1628's merge train showed
that a heavy effect's relock frame holds the top priority for a whole heavy frame. The worst
`r` per test was wifi_cadence 147.7 ms, fx_bench 122.5 ms, loaded_tls 66.9 ms and
heavy_effect_reachability 51.9 ms, against 1.2-1.5 ms for an ordinary effect. During that
frame only interrupts run, so the Wi-Fi and BLE tasks wait. The Prober therefore boosts a
relock frame only when the unlocked frame took at most 3 ms (`kBoostMaxCycles`, 480 k
cycles: any effect at 30 fps or faster). A heavier effect relocks at render's own priority,
as before #1628, and the confirmation above still rejects a disturbed lock.

Hardware results (forced relocks, `l` kept per generation):

| image | board | test | generations | kept | bad kept |
| --- | --- | --- | --- | --- | --- |
| confirm, 1/64 tolerance | c6-877188 | flooded | 110 | 111 | 0 (6 keep-last) |
| confirm, 1/40 | c6-fa0324 | relock_force gate, half flooded | 220 | 220 | 0 (1 keep-last) |
| confirm, 1/40, capped | c6-877188 | flooded | 110 | 111 | 0 |
| main | c6-877188 / c6-fa0324 | control-message runs | 2 x 30 | 62 | 38 |

Time at the top priority, capped image: 2.16 relock frames per generation on average,
median 1.28 ms and worst 1.50 ms each, so about 2.8 ms per effect change and at most
4 x 1.5 = 6 ms. No single frame is boosted for longer than one relock frame. The cap bounds
that frame at a 3 ms unlocked frame plus its cold misses (about 3.4 ms).

A heavier effect (4.4 ms per frame, 40-50 fps, flooded, with a 2 KB effect stored every
5 loads) relocks unboosted. In 60 generations: 0 late frames on both images. Kept locks
more than 4% above the run's 10th percentile: 1 in 61 with this change, 10 in 57 on main.

Control messages sent during an effect change, against the same messages with no change,
measured on the same board for each image (round trip, ms):

| board | image | change p50 / p99 / max | idle p50 / p99 / max |
| --- | --- | --- | --- |
| c6-877188 | main | 19.1 / 77.3 / 118.4 | 19.5 / 46.5 / 290.5 |
| c6-877188 | capped confirm | 19.8 / 80.9 / 159.7 | 19.1 / 43.8 / 141.7 |
| c6-fa0324 | main | 11.5 / 61.7 / 79.4 | 11.3 / 33.0 / 197.7 |
| c6-fa0324 | capped confirm | 12.1 / 59.0 / 77.3 | 11.9 / 26.9 / 72.7 |

An effect change costs control messages the same with and without the boost. Its p99 rises
by 30-35 ms on both images; that is the load itself, not the relock.

### Locks that fill the cache

A relock frame locks every line resident when it ends. If something else ran inside that
frame (an interrupt, the Wi-Fi task, a task at render's priority: a heavy effect's relock
frame isn't boosted), its lines are locked too. In a set whose ways are all locked, the
frame's own lines that were evicted can no longer be cached, so the frame runs 1.6-2.5x
slower under that lock (fx_bench signf2M: 2.33 M cycles unlocked, 5.8 M locked).

These locks became common in December 2026. In every fx_bench serial log of the merge
trains, the share of relock tries whose locked frame ran past 3/2 of unlocked rose with the
clock, on every board and whatever the code: 1 % (train 1225-424), 3 % (425), 6 % (429-430),
9 % (432-433), 10-15 % (435-448). Train 431's tree, run on 2026-12-26, read 10.5 % and failed
fx_bench's gate too. What predicts a bad lock is a disturbed relock frame (heavy effects:
median r/u 1.060 under a bad lock, 1.013 under a good one), and from 432 on a generation that
hit one usually hit it again on the next try (49 of 68). Each try ran 8 frames at that
speed, so an effect spent up to ~1 s at half its frame rate after it loaded. fx_bench's
window (1.5 s, the frame minimum) then saw only the relock frames and the bad locked ones,
and read a random effect 10-16 % slow per run. Why the device is busier during relock frames
later in the day is not known yet: the serial logs show no trend in littlefs write times,
mesh or receive work.

What a lock is worth (all fx_bench and HITL serial logs, median l/u of kept locks): 0.73
for light effects (unlocked frame under 480 k cycles), 0.97 for 480 k-1.5 M, 0.997 for
heavier ones.

**Cut.** When the first `kCutFrames` = 2 locked frames both run past 3/2 of u, the lock is
dropped at once and the generation runs unlocked (`cut` in the log). One slow frame is not
enough: on a light effect it can be a Wi-Fi burst. A light effect gets one more probe
`kRetryFrames` = 60 frames later, from a fresh u, because its cut can come from a u measured on
lighter frames than the effect settles to: an OSC deck or a kiosk look whose input arrives
after the load probed u = 50 k and every lock at 112 k, and the next generation of the same
look probed u = 167 k and kept that 112 k lock. Its relock frame is boosted and about 1 ms
long, so the retry costs no visible frame. A heavy effect isn't retried.

In the logs of 27 to 30 December, 557 of the 607 light cuts with a logged retry had such a
stale u (more than 1.2x lower than the fresh one), and the lamp ran up to twice as slow until
the retry (#2485). A lock less far above a stale u was rejected try after try instead, and
after the eighth the generation stayed unlocked. So the `kProbe` frames after a light effect's
first lock slower than u measure u again. If it is more than a quarter above the old one, the
relocks start over at once on the new u. This happens once per generation and not during a
flash write. Otherwise the relocks go on, or a cut waits for the retry above.

fx_bench now prints the run's counts from the serial log (`[cachelock] N generations: kept,
rejected, cut; bad relock tries`), so a rising rate stays visible while the gate is green. A
cut effect is measured unlocked: its window minimum is an unlocked frame, a few % above a
kept lock (sinM +0.8 %, signf2M +3 % against the golden numbers).

Firmware 1.19.5 has the same exposure: its Prober keeps the first lock with l <= u and
retries a slower one up to 3 times, 8 frames each, and never boosts the relock frame.
