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
